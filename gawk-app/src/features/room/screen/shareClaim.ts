// R97 (docs/100 D23): the claim key of this tab's desktop share, kept in
// session storage by the room's code, so a reload of the tab takes the share
// back (ClaimShare) within the relay's grace. Session storage on purpose: it
// dies with the tab, as the grant stash does (grantHandoff.ts). The share
// ticket itself is never stored anywhere (D19, §5.11).

const PREFIX = 'gawk:share-claim:';
const HEX32 = /^[0-9a-f]{32}$/;

function key(code: string): string {
  return PREFIX + code.toLowerCase();
}

export function saveShareClaim(code: string, claimKeyHex: string): void {
  try {
    sessionStorage.setItem(key(code), claimKeyHex.toLowerCase());
  } catch {
    // The claim lives only until this page goes.
  }
}

export function readShareClaim(code: string): string | null {
  try {
    const v = sessionStorage.getItem(key(code));
    return v !== null && HEX32.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function clearShareClaim(code: string): void {
  try {
    sessionStorage.removeItem(key(code));
  } catch {
    // nothing to clear
  }
}
