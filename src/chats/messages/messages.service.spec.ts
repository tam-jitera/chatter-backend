import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import { PUB_SUB } from '../../common/constants/injection-tokens';
import { UsersService } from '../../users/users.service';
import { ChatsRepository } from '../chats.repository';
import { MESSAGE_UPDATED } from './constants/pubsub-triggers';
import { UpdateMessageInput } from './dto/update-message.input';
import { MESSAGE_EDIT_WINDOW_MS, MessagesService } from './messages.service';

describe('MessagesService', () => {
  let service: MessagesService;
  let findOneLeanMock: jest.Mock;
  let findOneAndUpdateLeanMock: jest.Mock;
  let chatsRepositoryMock: {
    findOneAndUpdate: jest.Mock;
    model: {
      findOne: jest.Mock;
      findOneAndUpdate: jest.Mock;
      aggregate: jest.Mock;
    };
  };
  let usersServiceMock: {
    findOne: jest.Mock;
    toEntity: jest.Mock;
  };
  let pubSubMock: {
    publish: jest.Mock;
    asyncIterableIterator: jest.Mock;
  };

  const chatId = new Types.ObjectId().toHexString();
  const messageId = new Types.ObjectId().toHexString();
  const senderId = new Types.ObjectId().toHexString();
  const otherUserId = new Types.ObjectId().toHexString();

  const senderUser = {
    _id: new Types.ObjectId(senderId),
    email: 'sender@example.com',
    username: 'sender',
    imageUrl: 'https://example.com/avatar.png',
  };

  beforeEach(async () => {
    findOneLeanMock = jest.fn();
    findOneAndUpdateLeanMock = jest.fn();

    chatsRepositoryMock = {
      findOneAndUpdate: jest.fn(),
      model: {
        findOne: jest.fn().mockReturnValue({ lean: findOneLeanMock }),
        findOneAndUpdate: jest
          .fn()
          .mockReturnValue({ lean: findOneAndUpdateLeanMock }),
        aggregate: jest.fn(),
      },
    };

    usersServiceMock = {
      findOne: jest.fn().mockResolvedValue(senderUser),
      toEntity: jest.fn((u) => u),
    };

    pubSubMock = {
      publish: jest.fn().mockResolvedValue(undefined),
      asyncIterableIterator: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagesService,
        { provide: ChatsRepository, useValue: chatsRepositoryMock },
        { provide: UsersService, useValue: usersServiceMock },
        { provide: PUB_SUB, useValue: pubSubMock },
      ],
    }).compile();

    service = module.get<MessagesService>(MessagesService);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('updateMessage', () => {
    it('updates message content, sets editedAt, preserves createdAt, and publishes real-time event within 15 minutes', async () => {
      const now = new Date('2026-12-20T12:10:00.000Z');
      const createdAt = new Date('2026-12-20T12:00:00.000Z');
      jest.useFakeTimers().setSystemTime(now);

      const messageObjectId = new Types.ObjectId(messageId);
      const senderObjectId = new Types.ObjectId(senderId);

      findOneLeanMock.mockResolvedValue({
        _id: new Types.ObjectId(chatId),
        messages: [
          {
            _id: messageObjectId,
            content: 'Original text',
            createdAt,
            userId: senderObjectId,
          },
        ],
      });

      findOneAndUpdateLeanMock.mockResolvedValue({
        _id: new Types.ObjectId(chatId),
        messages: [
          {
            _id: messageObjectId,
            content: 'Updated text',
            createdAt,
            editedAt: now,
            userId: senderObjectId,
          },
        ],
      });

      const result = await service.updateMessage(
        { chatId, messageId, content: 'Updated text' },
        senderId,
      );

      expect(chatsRepositoryMock.model.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(chatId),
          messages: {
            $elemMatch: {
              _id: messageObjectId,
              userId: senderObjectId,
            },
          },
        },
        {
          $set: {
            'messages.$.content': 'Updated text',
            'messages.$.editedAt': now,
          },
        },
        {
          new: true,
          projection: {
            messages: { $elemMatch: { _id: messageObjectId } },
          },
        },
      );

      expect(result).toEqual({
        _id: messageObjectId,
        content: 'Updated text',
        createdAt,
        editedAt: now,
        chatId,
        user: senderUser,
      });

      expect(pubSubMock.publish).toHaveBeenCalledWith(MESSAGE_UPDATED, {
        messageUpdated: result,
      });
    });

    it('accepts an edit submitted at exactly the 15-minute boundary', async () => {
      const createdAt = new Date('2026-12-20T12:00:00.000Z');
      const now = new Date(createdAt.getTime() + MESSAGE_EDIT_WINDOW_MS);
      jest.useFakeTimers().setSystemTime(now);

      const messageObjectId = new Types.ObjectId(messageId);
      const senderObjectId = new Types.ObjectId(senderId);

      findOneLeanMock.mockResolvedValue({
        _id: new Types.ObjectId(chatId),
        messages: [
          {
            _id: messageObjectId,
            content: 'Original text',
            createdAt,
            userId: senderObjectId,
          },
        ],
      });

      findOneAndUpdateLeanMock.mockResolvedValue({
        _id: new Types.ObjectId(chatId),
        messages: [
          {
            _id: messageObjectId,
            content: 'Boundary edit',
            createdAt,
            editedAt: now,
            userId: senderObjectId,
          },
        ],
      });

      const result = await service.updateMessage(
        { chatId, messageId, content: 'Boundary edit' },
        senderId,
      );

      expect(result.content).toBe('Boundary edit');
      expect(result.editedAt).toEqual(now);
      expect(result.createdAt).toEqual(createdAt);
    });

    it('rejects edit by a user who is not the original sender with ForbiddenException', async () => {
      const createdAt = new Date();
      findOneLeanMock.mockResolvedValue({
        _id: new Types.ObjectId(chatId),
        messages: [
          {
            _id: new Types.ObjectId(messageId),
            content: 'Original text',
            createdAt,
            userId: new Types.ObjectId(senderId),
          },
        ],
      });

      await expect(
        service.updateMessage(
          { chatId, messageId, content: 'Hijacked text' },
          otherUserId,
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(chatsRepositoryMock.model.findOneAndUpdate).not.toHaveBeenCalled();
      expect(pubSubMock.publish).not.toHaveBeenCalled();
    });

    it('rejects edit after more than 15 minutes with "Edit window expired"', async () => {
      const createdAt = new Date('2026-12-20T12:00:00.000Z');
      const now = new Date(createdAt.getTime() + MESSAGE_EDIT_WINDOW_MS + 1);
      jest.useFakeTimers().setSystemTime(now);

      findOneLeanMock.mockResolvedValue({
        _id: new Types.ObjectId(chatId),
        messages: [
          {
            _id: new Types.ObjectId(messageId),
            content: 'Original text',
            createdAt,
            userId: new Types.ObjectId(senderId),
          },
        ],
      });

      await expect(
        service.updateMessage(
          { chatId, messageId, content: 'Late edit' },
          senderId,
        ),
      ).rejects.toThrow(new BadRequestException('Edit window expired'));

      expect(chatsRepositoryMock.model.findOneAndUpdate).not.toHaveBeenCalled();
      expect(pubSubMock.publish).not.toHaveBeenCalled();
    });

    it.each(['', '   ', '\t\n '])(
      'rejects empty or whitespace-only content (%j) with BadRequestException',
      async (invalidContent) => {
        await expect(
          service.updateMessage(
            { chatId, messageId, content: invalidContent },
            senderId,
          ),
        ).rejects.toThrow(BadRequestException);

        expect(chatsRepositoryMock.model.findOne).not.toHaveBeenCalled();
        expect(
          chatsRepositoryMock.model.findOneAndUpdate,
        ).not.toHaveBeenCalled();
        expect(pubSubMock.publish).not.toHaveBeenCalled();
      },
    );

    it('rejects when the message does not exist or was deleted with NotFoundException', async () => {
      findOneLeanMock.mockResolvedValue(null);

      await expect(
        service.updateMessage(
          { chatId, messageId, content: 'Updated text' },
          senderId,
        ),
      ).rejects.toThrow(NotFoundException);

      expect(chatsRepositoryMock.model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('rejects invalid ObjectId values with NotFoundException', async () => {
      await expect(
        service.updateMessage(
          { chatId: 'invalid-id', messageId, content: 'Updated text' },
          senderId,
        ),
      ).rejects.toThrow(NotFoundException);

      expect(chatsRepositoryMock.model.findOne).not.toHaveBeenCalled();
    });

    it('rejects with NotFoundException if the message is deleted before update commits', async () => {
      const createdAt = new Date();
      findOneLeanMock.mockResolvedValue({
        _id: new Types.ObjectId(chatId),
        messages: [
          {
            _id: new Types.ObjectId(messageId),
            content: 'Original text',
            createdAt,
            userId: new Types.ObjectId(senderId),
          },
        ],
      });
      findOneAndUpdateLeanMock.mockResolvedValue(null);

      await expect(
        service.updateMessage(
          { chatId, messageId, content: 'Updated text' },
          senderId,
        ),
      ).rejects.toThrow(NotFoundException);

      expect(pubSubMock.publish).not.toHaveBeenCalled();
    });

    it('keeps the saved edit and returns the updated message even if real-time publish fails', async () => {
      const now = new Date('2026-12-20T12:05:00.000Z');
      const createdAt = new Date('2026-12-20T12:00:00.000Z');
      jest.useFakeTimers().setSystemTime(now);

      const messageObjectId = new Types.ObjectId(messageId);
      const senderObjectId = new Types.ObjectId(senderId);

      findOneLeanMock.mockResolvedValue({
        _id: new Types.ObjectId(chatId),
        messages: [
          {
            _id: messageObjectId,
            content: 'Original text',
            createdAt,
            userId: senderObjectId,
          },
        ],
      });

      findOneAndUpdateLeanMock.mockResolvedValue({
        _id: new Types.ObjectId(chatId),
        messages: [
          {
            _id: messageObjectId,
            content: 'Saved despite pubsub failure',
            createdAt,
            editedAt: now,
            userId: senderObjectId,
          },
        ],
      });

      pubSubMock.publish.mockRejectedValue(new Error('Redis disconnected'));

      const result = await service.updateMessage(
        { chatId, messageId, content: 'Saved despite pubsub failure' },
        senderId,
      );

      expect(chatsRepositoryMock.model.findOneAndUpdate).toHaveBeenCalledTimes(
        1,
      );
      expect(result.content).toBe('Saved despite pubsub failure');
      expect(result.editedAt).toEqual(now);
    });
  });

  describe('UpdateMessageInput DTO validation', () => {
    it('rejects empty and whitespace-only content', async () => {
      const emptyDto = Object.assign(new UpdateMessageInput(), {
        chatId,
        messageId,
        content: '',
      });
      const whitespaceDto = Object.assign(new UpdateMessageInput(), {
        chatId,
        messageId,
        content: '   \n\t ',
      });
      const validDto = Object.assign(new UpdateMessageInput(), {
        chatId,
        messageId,
        content: 'Valid edit',
      });

      expect((await validate(emptyDto)).length).toBeGreaterThan(0);
      expect((await validate(whitespaceDto)).length).toBeGreaterThan(0);
      expect((await validate(validDto)).length).toBe(0);
    });
  });
});
