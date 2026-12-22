/* The ONLY file other modules may import from hiring (enforced by `npm run lint:arch`).
   Export the module, read services and response types — never repositories, domain internals or DTO classes
   meant for this module's own controllers. */
export { HiringModule } from './hiring.module.js';
export { HiringHandoffService } from './application/hiring-handoff.service.js';
export type {
  AcceptanceWithdrawnListener,
  HandoffOffer,
  JoiningFormMail,
  PreOfferDocuments,
  PreOfferFile,
} from './application/hiring-handoff.service.js';
export { hasFullHiringAccess } from './application/hiring-access.js';
