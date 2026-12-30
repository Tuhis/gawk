// R100 (docs/103 D22, OD25): the deployment's own operatorContact, shown in
// the landing footer, on the terms page and at the foot of the Report and
// Block sheets. Nothing at all when it is unset.

import { getOperatorContact } from '../../config';
import { CONTACT_LABEL } from './reportCopy';

// An address that reads as an e-mail address gets a mailto link; anything
// else (a URL, a name) is shown as written.
function mailto(contact: string): string | null {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(contact) ? `mailto:${contact}` : null;
}

export function ContactLink({ contact }: { contact: string }) {
  const href = mailto(contact);
  return href ? <a href={href}>{contact}</a> : <span>{contact}</span>;
}

// "Contact: info@example.org", or nothing.
export function ContactLine({ className }: { className?: string }) {
  const contact = getOperatorContact();
  if (contact === null) return null;
  return (
    <p className={className} data-testid="operator-contact">
      {CONTACT_LABEL}: <ContactLink contact={contact} />
    </p>
  );
}
