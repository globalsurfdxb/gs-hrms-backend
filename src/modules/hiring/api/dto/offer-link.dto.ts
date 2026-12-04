import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Equals, IsBoolean, IsString, MaxLength, MinLength } from 'class-validator';
import { MAX_SIGNATURE_BYTES } from '../../domain/offer-link.js';
import { REASON_MAX } from '../../domain/offer.rules.js';

/* What the candidate sends from the offer link (step 6b, BR-HIR-014). The token travels in the X-Offer-Token header,
   never in the body or the URL of the API call (request logs record URLs). */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** base64 of the largest PNG kept, plus the data-URL prefix. */
const SIGNATURE_MAX = Math.ceil(MAX_SIGNATURE_BYTES / 3) * 4 + 30;

export class AcceptOfferByLinkDto {
  @ApiProperty({
    example: 'Hamza Farouk',
    maxLength: 200,
    description: 'Typed full name; must be the name on the offer (case, accents and spacing aside)',
  })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name: string;

  @ApiProperty({
    example: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA…',
    maxLength: SIGNATURE_MAX,
    description: 'The drawn signature as a PNG data URL (signature pad), at most 150 kB and 2000 × 2000 px',
  })
  @IsString()
  @MaxLength(SIGNATURE_MAX)
  signature: string;

  @ApiProperty({
    example: true,
    description: 'Ticked "I have read the offer letter and accept the position and terms"',
  })
  @IsBoolean()
  @Equals(true, { message: 'Confirm that you have read the offer letter' })
  agree: boolean;
}

export class DeclineOfferByLinkDto {
  @ApiProperty({ example: 'I accepted another offer', maxLength: REASON_MAX })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Tell us briefly why you are declining' })
  @MaxLength(REASON_MAX)
  reason: string;
}
