import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { MessagesResolver } from './messages.resolver';
import { MessagesService } from './messages.service';

describe('MessagesResolver', () => {
  let resolver: MessagesResolver;
  let messagesServiceMock: {
    createMessage: jest.Mock;
    updateMessage: jest.Mock;
    getMessages: jest.Mock;
    messageCreated: jest.Mock;
    messageUpdated: jest.Mock;
  };

  beforeEach(async () => {
    messagesServiceMock = {
      createMessage: jest.fn(),
      updateMessage: jest.fn(),
      getMessages: jest.fn(),
      messageCreated: jest.fn(),
      messageUpdated: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagesResolver,
        { provide: MessagesService, useValue: messagesServiceMock },
      ],
    }).compile();

    resolver = module.get<MessagesResolver>(MessagesResolver);
  });

  it('should be defined', () => {
    expect(resolver).toBeDefined();
  });

  it('delegates updateMessage mutation to MessagesService with current user id', async () => {
    const input = {
      chatId: new Types.ObjectId().toHexString(),
      messageId: new Types.ObjectId().toHexString(),
      content: 'Edited text',
    };
    const user = {
      _id: new Types.ObjectId().toHexString(),
      email: 'user@example.com',
      username: 'user',
      imageUrl: '',
    };
    const expected = {
      _id: new Types.ObjectId(input.messageId),
      content: input.content,
      createdAt: new Date(),
      editedAt: new Date(),
      chatId: input.chatId,
      user: { ...user, _id: new Types.ObjectId(user._id) },
    };
    messagesServiceMock.updateMessage.mockResolvedValue(expected);

    const result = await resolver.updateMessage(input, user);

    expect(messagesServiceMock.updateMessage).toHaveBeenCalledWith(
      input,
      user._id,
    );
    expect(result).toBe(expected);
  });

  it('delegates messageUpdated subscription to MessagesService', async () => {
    const iterator = Symbol('iterator');
    messagesServiceMock.messageUpdated.mockResolvedValue(iterator);

    const result = await resolver.messageUpdated({ chatIds: ['chat-1'] });

    expect(messagesServiceMock.messageUpdated).toHaveBeenCalledTimes(1);
    expect(result).toBe(iterator);
  });
});
