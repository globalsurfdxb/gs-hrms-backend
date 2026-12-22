import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/* Sign-in accounts with a password (until Microsoft sign-in). The password itself is checked by BR-AUTH-001 in the
   service (12–128 characters, not the email); the length cap here only bounds the request. */

export class SetPasswordDto {
  @ApiPropertyOptional({
    example: 'correct horse battery staple',
    description:
      '12–128 characters, not the email address. Leave it out to have the server make one: it is returned once as ' +
      '`generatedPassword` — share it with the person privately.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  password?: string;
}

export class PasswordAccountResponse {
  @ApiProperty({ example: 'GS-160' }) employeeCode: string;
  @ApiProperty({ example: 'Jane Doe' }) fullName: string;
  @ApiProperty({ example: 'jane.doe@example.com', description: 'Signs in with this email' }) email: string;
  @ApiProperty({ example: 'HR' }) role: string;
  @ApiProperty({ example: 'ACTIVE', description: 'Only ACTIVE and OFFBOARDING may sign in' }) employmentStatus: string;
  @ApiProperty({ description: 'When the password was last set or reset' }) passwordSetAt: string;
  @ApiProperty({ nullable: true, type: String }) lastSignInAt: string | null;
  @ApiProperty({ description: 'Locked after 5 wrong passwords in a row, for 15 minutes (BR-AUTH-003)' })
  locked: boolean;
  @ApiProperty({ nullable: true, type: String }) lockedUntil: string | null;
}

export class SetPasswordResponse {
  @ApiProperty({ example: 'GS-160' }) employeeCode: string;
  @ApiProperty({ example: 'Jane Doe' }) fullName: string;
  @ApiProperty({ example: 'jane.doe@example.com', description: 'Signs in with this email' }) email: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Kx7p-2mQe-Rt9w-Hb4n',
    description: 'The password the server made, shown only here; null when you gave one',
  })
  generatedPassword: string | null;
  @ApiProperty() passwordSetAt: string;
  @ApiProperty({ example: 1, description: 'Their sessions that were ended (they sign in again with the new password)' })
  sessionsEnded: number;
}

export class RemovePasswordResponse {
  @ApiProperty({ example: 'GS-160' }) employeeCode: string;
  @ApiProperty({ example: 1 }) sessionsEnded: number;
}
