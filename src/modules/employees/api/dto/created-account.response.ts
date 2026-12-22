import { ApiProperty } from '@nestjs/swagger';

export class CreatedAccountResponse {
  @ApiProperty({ example: 'GS-160', description: 'The new employee code' }) employeeCode: string;
  @ApiProperty({ example: 'Sam Example' }) fullName: string;
  @ApiProperty({ example: 'sam.example@example.com', description: 'Signs in with this email' }) email: string;
  @ApiProperty({ example: 'HR' }) role: string;
  @ApiProperty({ example: 'ACTIVE' }) employmentStatus: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Kx7p-2mQe-Rt9w-Hb4n',
    description: 'The password the server made, shown only here; null when you gave one',
  })
  generatedPassword: string | null;

  static from(
    this: void,
    r: { employeeCode: string; fullName: string; email: string; role: string },
    generatedPassword: string | null,
  ): CreatedAccountResponse {
    return {
      employeeCode: r.employeeCode,
      fullName: r.fullName,
      email: r.email,
      role: r.role,
      employmentStatus: 'ACTIVE',
      generatedPassword,
    };
  }
}
