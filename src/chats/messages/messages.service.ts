import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ChatsRepository } from '../chats.repository';
import { CreateMessageInput } from './dto/create-message.input';
import { UpdateMessageInput } from './dto/update-message.input';
import { Message } from './entities/message.entity';
import { Types } from 'mongoose';
import { GetMessagesArgs } from './dto/get-messages.args';
import { PUB_SUB } from '../../common/constants/injection-tokens';
import { PubSubEngine } from 'graphql-subscriptions';
import { MESSAGE_CREATED, MESSAGE_UPDATED } from './constants/pubsub-triggers';
import { MessageDocument } from './entities/message.document';
import { UsersService } from '../../users/users.service';
import { ChatDocument } from '../entities/chat.document';

export const MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000;

@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);

  constructor(
    private readonly chatsRepository: ChatsRepository,
    private readonly usersService: UsersService,
    @Inject(PUB_SUB) private readonly pubSub: PubSubEngine,
  ) {}

  async createMessage({ content, chatId }: CreateMessageInput, userId: string) {
    const messageDocument: MessageDocument = {
      content,
      userId: new Types.ObjectId(userId),
      createdAt: new Date(),
      _id: new Types.ObjectId(),
    };
    await this.chatsRepository.findOneAndUpdate(
      {
        _id: new Types.ObjectId(chatId),
      },
      {
        $push: {
          messages: messageDocument,
        },
      },
    );
    const message: Message = {
      ...messageDocument,
      chatId,
      user: await this.usersService.findOne(userId),
    };
    await this.pubSub.publish(MESSAGE_CREATED, {
      messageCreated: message,
    });
    return message;
  }

  async updateMessage(
    { chatId, messageId, content }: UpdateMessageInput,
    userId: string,
  ): Promise<Message> {
    if (!content || content.trim().length === 0) {
      throw new BadRequestException(
        'Message content cannot be empty or whitespace only',
      );
    }

    if (!Types.ObjectId.isValid(chatId) || !Types.ObjectId.isValid(messageId)) {
      throw new NotFoundException('Message not found.');
    }

    const now = new Date();
    const chatObjectId = new Types.ObjectId(chatId);
    const messageObjectId = new Types.ObjectId(messageId);

    const chat = await this.chatsRepository.model
      .findOne(
        {
          _id: chatObjectId,
          'messages._id': messageObjectId,
        },
        {
          messages: { $elemMatch: { _id: messageObjectId } },
        },
      )
      .lean<ChatDocument>();

    const existingMessage = chat?.messages?.[0];
    if (!existingMessage) {
      throw new NotFoundException('Message not found.');
    }

    if (existingMessage.userId.toString() !== userId) {
      throw new ForbiddenException('You can only edit your own messages.');
    }

    const createdAtMs = new Date(existingMessage.createdAt).getTime();
    if (now.getTime() - createdAtMs > MESSAGE_EDIT_WINDOW_MS) {
      throw new BadRequestException('Edit window expired');
    }

    const updatedChat = await this.chatsRepository.model
      .findOneAndUpdate(
        {
          _id: chatObjectId,
          messages: {
            $elemMatch: {
              _id: messageObjectId,
              userId: new Types.ObjectId(userId),
            },
          },
        },
        {
          $set: {
            'messages.$.content': content,
            'messages.$.editedAt': now,
          },
        },
        {
          new: true,
          projection: {
            messages: { $elemMatch: { _id: messageObjectId } },
          },
        },
      )
      .lean<ChatDocument>();

    const updatedMessageDoc = updatedChat?.messages?.[0];
    if (!updatedMessageDoc) {
      throw new NotFoundException('Message not found.');
    }

    const message: Message = {
      _id: updatedMessageDoc._id,
      content: updatedMessageDoc.content,
      createdAt: updatedMessageDoc.createdAt,
      editedAt: updatedMessageDoc.editedAt,
      chatId,
      user: await this.usersService.findOne(userId),
    };

    try {
      await this.pubSub.publish(MESSAGE_UPDATED, {
        messageUpdated: message,
      });
    } catch (err) {
      this.logger.error('Failed to publish message update', err);
    }

    return message;
  }

  async countMessages(chatId: string) {
    return (
      await this.chatsRepository.model.aggregate([
        { $match: { _id: new Types.ObjectId(chatId) } },
        { $unwind: '$messages' },
        { $count: 'messages' },
      ])
    )[0];
  }

  async getMessages({ chatId, skip, limit }: GetMessagesArgs) {
    const messages = await this.chatsRepository.model.aggregate([
      { $match: { _id: new Types.ObjectId(chatId) } },
      { $unwind: '$messages' },
      { $replaceRoot: { newRoot: '$messages' } },
      { $sort: { createdAt: -1 } },
      { $skip: skip },
      { $limit: limit },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
      { $unset: 'userId' },
      { $set: { chatId } },
    ]);
    for (const message of messages) {
      message.user = this.usersService.toEntity(message.user);
    }
    return messages;
  }

  async messageCreated() {
    return this.pubSub.asyncIterableIterator(MESSAGE_CREATED);
  }

  async messageUpdated() {
    return this.pubSub.asyncIterableIterator(MESSAGE_UPDATED);
  }
}
