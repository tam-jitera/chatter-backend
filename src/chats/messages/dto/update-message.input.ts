import { Field, InputType } from '@nestjs/graphql';
import { IsNotEmpty, IsString, Matches } from 'class-validator';

@InputType()
export class UpdateMessageInput {
  @Field()
  @IsString()
  @IsNotEmpty()
  chatId: string;

  @Field()
  @IsString()
  @IsNotEmpty()
  messageId: string;

  @Field()
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, {
    message: 'content must not be empty or whitespace only',
  })
  content: string;
}
