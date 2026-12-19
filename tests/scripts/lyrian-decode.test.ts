/**
 * Tests for scripts/lib/lyrian-decode.mjs (P1.1).
 *
 * Encoded samples come from the canonical v0.13.3 website export:
 * "Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3/*.json"
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isLikelyBase64Html,
  decodeBase64IfEncoded,
  htmlToPlainText,
  decodeLyrianText,
  slugifyLyrian
} from '../../scripts/lib/lyrian-decode.mjs';

// --- Real samples from the RPG v0.13.3 exports ----------------------------

// class-details.json aeromancer.requirements (Base64 of HTML)
const AEROMANCER_REQ = 'PHA+QW55IGNsYXNzIG1hc3RlcmVkIG9yIFdpbmQgbWFzdGVyZWQuPC9wPg==';
// class-details.json sword-paladin.requirements (Base64 of HTML)
const SWORD_PALADIN_REQ = 'PHA+SHVtYW4uPC9wPg==';
// class-details.json alchemist.requirements (Base64 of HTML "<p>None.</p>")
const NONE_REQ = 'PHA+Tm9uZTwvcD4=';
// class-details.json archer.requirements (Base64 of PLAIN TEXT, no HTML)
const ARCHER_REQ = 'UmFuZ2VyIG1hc3RlcmVkLg==';
// class-details.json aeromaster.requirements (Base64 of plain text)
const AEROMASTER_REQ = 'QWVyb21hbmNlciBtYXN0ZXJlZC4=';
// class-details.json berserker.requirements (Base64 of plain text)
const BERSERKER_REQ = 'QW55IGNsYXNzIG1hc3RlcmVkLg==';

// breakthroughs.json[78] (Pipoltr): <ul>/<li>/<strong> list with &nbsp; runs
const PIPOLTR = 'PHVsPjxsaT48c3Ryb25nPkFwcGVhcmFuY2U6Jm5ic3A7PC9zdHJvbmc+UGlwb2x0ciBhcHBlYXJzIGFzIGEgZ2lhbnQgc2NhcmFiIGJlZXRsZSB3aG9zZSBjYXJhcGFjZSBnbGludHMgd2l0aCBhIG1ldGFsbGljIHNoZWVuIGxpa2UgYnVybmlzaGVkIGJyb256ZSBhbmQgZW1lcmFsZCBncmVlbi4mbmJzcDsgSGlzIHByZXNlbmNlIGlzIGJvdGggb3RoZXJ3b3JsZGx5IGFuZCBhbmNpZW50LCBjdXJ2ZWQgYW50ZW5uYWUgc3Byb3V0IGZyb20gaGlzIGhlYWQgdGhhdCBjYW4gZGV0ZWN0IHRoZSBoZWFsdGggb2YgcGxhbnRzLiZuYnNwOyBIaXMgY29tcG91bmQgZXllcyBzaGluZSBsaWtlIGJyaWxsaWFudCBnZW1zLjwvbGk+PGxpPjxzdHJvbmc+RGVzaXJlczombmJzcDs8L3N0cm9uZz5QaXBvbHRy4oCZcyBkZXNpcmUgaXMgdGhlIGhlYWx0aCBvZiBuYXR1cmUuPC9saT48bGk+PHN0cm9uZz5QYWN0IENvc3Q6Jm5ic3A7IDwvc3Ryb25nPjEgTWF4aW11bSBNYW5hLjwvbGk+PGxpPjxzdHJvbmc+QXR0dW5lbWVudCBDb3N0Ojwvc3Ryb25nPiBOb25lPC9saT48bGk+PHN0cm9uZz5SZS1TdW1tb24gRWlkb2xvbjombmJzcDs8L3N0cm9uZz4mbmJzcDtDaGFyYWN0ZXIgbXVzdCBzcGVuZCBhbiBFUCB0byBwZXJmb3JtIDEgZGF5IG9mIGdhcmRlbmluZyB3b3JrIGJlZm9yZSByZXN1bW1vbmluZyBQaXBvbHRyLjwvbGk+PC91bD48cD5XaGVuIHlvdSBjb250cmFjdCBQaXBvbHRyLCB5b3UgYXJlIGFibGUgdG8gYXR0dW5lIHRvIGl0LiBXaGlsZSBhdHR1bmVkLCB5b3UgZ2FpbiBhY2Nlc3MgdGhlIFZpbmUgV2FsbCBDb3ZlciBhYmlsaXR5IHRocm91Z2ggeW91ciBDaGFubmVsIEVpZG9sb24gYWJpbGl0eS4gWW91IHN1bW1vbiB0aGUgUmhpbm9jZXJvcyBCZWV0bGUgZm9yIHlvdXIgTGVzc2VyIEVpZG9sb24gYW5kIFBpcG9sdHIgZm9yIHlvdXIgRWlkb2xvbi4gKFRoZSBzdGF0cyBmb3IgdGhlc2UgYXJlIGxpc3RlZCB1bmRlciBtb25zdGVycy4pPC9wPg==';

// item-details.json adventurer-s-kit.description: <strong> fragments + &nbsp;
const ADVENTURER_KIT = 'PHA+QWR2ZW50dXJpbmcga2l0cyBjb250YWluIGFsbCBvZiB0aGUgYmFzaWMgdG9vbHMgZm9yIGFkdmVudHVyaW5nLiZuYnNwO0luY2x1ZGVkIGluIHRoZSBraXQ6PHN0cm9uZz4gPC9zdHJvbmc+QmFja3BhY2s8c3Ryb25nPiwgPC9zdHJvbmc+RmxpbnQgYW5kIHN0ZWVsLCBSb3BlLCBOb3RlYm9vaywgUGVuLCBDb21wYXNzLCBCZWRyb2xsLCBUb3JjaGVzLCBIYW5kIE1pcnJvci48L3A+PHA+PHN0cm9uZz5FZmZlY3Q6PC9zdHJvbmc+IFlvdSBjYW4gdXNlIHRoZSBpdGVtcyBmb3IgdGhlaXIgdmFyaW91cyBwdXJwb3NlcyB3aXRoaW4gcmVhc29uLiBDYW4gc3RvcmUgdXAgdG8gNSBidXJkZW4gb2YgQWR2ZW50dXJpbmcgRXNzZW50aWFscywgYSBOb3J0aGkgTGFudGVybiBvciBpdGVtcyBpbmNsdWRlZCBpbiB0aGlzIGtpdCBpbiBhIGNvbWJhdCByZWFkeSBzdGF0ZSBmb3IgMCBidXJkZW4gYW5kIGNvbnRhaW5zIGEgdG9yY2gvbGFudGVybiBob2xzdGVyIGZvciBoYW5kcyBvZmYgdG9yY2gvbGFudGVybiB1c2UgZm9yIGxpZ2h0IHB1cnBvc2VzLiBDYW5ub3Qgc3RvcmUga2l0cyBvciBvdGhlciBidXJkZW4gcmVkdWNpbmcgaXRlbXMgaW4gdGhpcyBjb21iYXQgcmVhZHkgc3RhdGUuPC9wPg==';

// item-details.json alchemy-materials.description: headings + <figure>/<table> + nested <ul>
const ALCHEMY_TABLE = 'PGgyPkFsY2hlbXkgSGVyYnM6PC9oMj48ZmlndXJlIGNsYXNzPSJ0YWJsZSI+PHRhYmxlPjx0aGVhZD48dHI+PHRoPjxzdHJvbmc+UmFyaXR5PC9zdHJvbmc+PC90aD48dGg+PHN0cm9uZz5GaXJlPC9zdHJvbmc+Jm5ic3A7PC90aD48dGg+PHN0cm9uZz5XYXRlcjwvc3Ryb25nPiZuYnNwOzwvdGg+PHRoPjxzdHJvbmc+RWFydGg8L3N0cm9uZz4mbmJzcDs8L3RoPjx0aD48c3Ryb25nPldpbmQ8L3N0cm9uZz4mbmJzcDs8L3RoPjx0aD48c3Ryb25nPkFyY2FuZTwvc3Ryb25nPiZuYnNwOzwvdGg+PC90cj48L3RoZWFkPjx0Ym9keT48dHI+PHRkPjxzdHJvbmc+Q29tbW9uICZuYnNwOyZuYnNwOzwvc3Ryb25nPjwvdGQ+PHRkPjYwIENsaW0gJm5ic3A7Jm5ic3A7PC90ZD48dGQ+NTAgQ2xpbSAmbmJzcDsmbmJzcDs8L3RkPjx0ZD41NSBDbGltICZuYnNwOyZuYnNwOzwvdGQ+PHRkPjU1IENsaW0gJm5ic3A7Jm5ic3A7PC90ZD48dGQ+NjUgQ2xpbTwvdGQ+PC90cj48dHI+PHRkPjxzdHJvbmc+UmFyZSAmbmJzcDsmbmJzcDs8L3N0cm9uZz48L3RkPjx0ZD4zMDAgQ2xpbSAmbmJzcDsmbmJzcDs8L3RkPjx0ZD4yNTAgQ2xpbSAmbmJzcDsmbmJzcDs8L3RkPjx0ZD4yNzUgQ2xpbSAmbmJzcDsmbmJzcDs8L3RkPjx0ZD4yNzUgQ2xpbSAmbmJzcDsmbmJzcDs8L3RkPjx0ZD4zMjUgQ2xpbTwvdGQ+PC90cj48dHI+PHRkPjxzdHJvbmc+TXlzdGljICZuYnNwOyZuYnNwOzwvc3Ryb25nPjwvdGQ+PHRkPjYwMCBDbGltICZuYnNwOyZuYnNwOzwvdGQ+PHRkPjUwMCBDbGltICZuYnNwOyZuYnNwOzwvdGQ+PHRkPjU1MCBDbGltICZuYnNwOyZuYnNwOzwvdGQ+PHRkPjU1MCBDbGltICZuYnNwOyZuYnNwOzwvdGQ+PHRkPjY1MCBDbGltPC90ZD48L3RyPjx0cj48dGQ+PHN0cm9uZz5TdXByZW1lICZuYnNwOyZuYnNwOzwvc3Ryb25nPjwvdGQ+PHRkPjEyMDAgQ2xpbSAmbmJzcDsmbmJzcDs8L3RkPjx0ZD4xMDAwIENsaW0gJm5ic3A7Jm5ic3A7PC90ZD48dGQ+MTEwMCBDbGltICZuYnNwOyZuYnNwOzwvdGQ+PHRkPjExMDAgQ2xpbSAmbmJzcDsmbmJzcDs8L3RkPjx0ZD4xMzAwIENsaW08L3RkPjwvdHI+PC90Ym9keT48L3RhYmxlPjwvZmlndXJlPjxoMj5BbGNoZW15IEhlcmIgTWl4aW5nPC9oMj48cD5XaGVuIGNyYWZ0aW5nIGFzIGFuIGFsY2hlbWlzdCwgeW91IG1heSBhZGQgYWRkaXRpb25hbCBoZXJicyBhbmQgYWxjaGVteSBtYXRlcmlhbHMgaW50byB0aGUgbWl4LiBCeSBhZGRpbmcgaW4gYW4gZXh0cmEgYW1vdW50IG9mIGFsY2hlbXkgdW5pdHMgYXMgd2VsbCBhcyB0aGUgZXhhY3Qgc2FtZSBoZXJicyBhcyB0aGUgcmVjaXBlIG5lZWRzLCB5b3UgZ2V0IGV4dHJhIGRpY2UuPC9wPjx1bD48bGk+U21hbGwgSGVyYiBNaXg8dWw+PGxpPlJlcXVpcmVkIGV4dHJhJ3M6IDJ4IHJlY2lwZSdzIG9yaWdpbmFsIGNvc3QuPC9saT48bGk+RWZmZWN0OiArMSBDcmFmdGluZyBEaWNlPC9saT48L3VsPjwvbGk+PGxpPk1lZGl1bSBIZXJiIE1peDx1bD48bGk+UmVxdWlyZWQgZXh0cmEnczogNHggcmVjaXBlJ3Mgb3JpZ2luYWwgY29zdC48L2xpPjxsaT5FZmZlY3Q6ICsyIENyYWZ0aW5nIERpY2U8L2xpPjwvdWw+PC9saT48bGk+TGFyZ2UgSGVyYiBNaXg8dWw+PGxpPlJlcXVpcmVkIGV4dHJhJ3M6IDh4IHJlY2lwZSdzIG9yaWdpbmFsIGNvc3QuPC9saT48bGk+RWZmZWN0OiArMyBDcmFmdGluZyBEaWNlPC9saT48L3VsPjwvbGk+PGxpPlN1cHJlbWUgSGVyYiBNaXg8dWw+PGxpPlJlcXVpcmVkIGV4dHJhJ3M6IDE0eCByZWNpcGUncyBvcmlnaW5hbCBjb3N0LjwvbGk+PGxpPkVmZmVjdDogKzQgQ3JhZnRpbmcgRGljZTwvbGk+PC91bD48L2xpPjwvdWw+';

// classes.json[2] (Fayto Zhelti): &nbsp; runs + literal em dashes / curly quotes
const FAYTO = 'PHA+TGVnZW5kcyBoYXZlIGl0IHRoYXQgRmF5dG8gWmhlbHRpIHdhcyB0aGUgZmlyc3QgdHJ1ZSBhZHZlbnR1cmVyLCBhIHNwaXJpdGVkIHlvdW5nIGdpcmwgZnJvbSBhIGh1bWJsZSB0b3duIGluIHRoZSBLaW5nZG9tIG9mIEFscGludW0uICZuYnNwO0hlciBGYXRoZXIgd2FzIGFuIGV4cGxvcmVyIGFuZCBGYXl0byBkcmVhbWVkIG9mIGZvbGxvd2luZyBpbiBoaXMgZm9vdHN0ZXBzLjwvcD48cD5ZZXQsIGFzIGNoaWxkaG9vZCBiZWdhbiB0byBmYWRlIGF3YXksIGEgcGFpbmZ1bCByZWFsaXphdGlvbiBjcmF3bGVkIHdpdGhpbiBoZXIgaGVhcnQ6ICZuYnNwO3RoZSBpbmNyZWRpYmx5IHBoeXNpY2FsIGZlYXRzIG9mIHN0cmVuZ3RoIGhlciBmYXRoZXIgZWZmb3J0bGVzc2x5IHBlcmZvcm1lZCBhbHdheXMgbGF5IGp1c3QgYmV5b25kIGdyYXNwLiAmbmJzcDtObyBhbW91bnQgb2YgYmxvb2QsIHN3ZWF0IG9yIHRlYXJzIGNvdWxkIG92ZXJjb21lIHRoZSBhbmd1aXNoIG9mIGhlciBwaHlzaWNhbCByZWFsaXR5LiAmbmJzcDtTaGUgd2F0Y2hlZCBoZXIgeW91bmdlciBicm90aGVycyBzdXJwYXNzIGhlciBpbiBzdHJlbmd0aCwgam9pbmluZyB0aGVpciBmYXRoZXIgb24gdGhpcyBleHBlZGl0aW9ucyBzaGUgeWVhcm5lZCBmb3IuICZuYnNwO0xvbmVsaW5lc3MgYmVnYW4gdG8gaW5mZWN0IGhlciBoZWFydCB0aGF0IGFjaGVkIGZvciBhZHZlbnR1cmUsIGJ1dCBmYXRlIGhhZCBjcnVlbGx5IGRlbmllZCBoZXIgdGhhdCBwYXRoLjwvcD48cD5TdGlsbCBzaGUgcGVyc2lzdGVkLCBldmVuIGluIGhlciBwYWluLi4uIHRpcmVsZXNzbHkgc3RyaWtpbmcgdGhlIHNhbWUgdHJlZSBkYXkgYWZ0ZXIgZGF5IGZvciB5ZWFycy48L3A+PHA+SHVtYW5zIGJhcmVseSBoYWQgdGhlIGxpZmVzcGFuIHRvIG1hc3RlciB0aGUgYXJjYW5lIGFydHPigJR3aGljaCBhdCB0aGUgdGltZSB3ZXJlIGluY3JlZGlibHkgY29tcGxleCB3aXRob3V0IHNob3J0Y3V0cy4gJm5ic3A7SGVyIE1vdGhlciwgYW4gYXJjYW5lIHByYWN0aXRpb25lciwgdGF1Z2h0IGhlciBkYXVnaHRlciB0aGUgbWV0aG9kcyBvZiB1dGlsaXppbmcgbWFnaWMgZm9yIG11bmRhbmUgdGFza3M6ICZuYnNwO2hlYXRpbmcgd2F0ZXIga2V0dGxlcyBhbmQgc3RpcnJpbmcgdXAgYSBnZW50bGUgd2hpcmxwb29sIHRvIGRvIGxhdW5kcnkuICZuYnNwO1doaWxlIHByYWN0aWNpbmcgdGhlc2UgaHVtYmxlIGhvbWVjcmFmdHMsIEZheXRvIHJlbWVtYmVyZWQgdGhhdCBmZWVsaW5nLCB0aGUgdGluZ2xpbmcgc3VyZ2UgdGhhdCByYW4gdGhyb3VnaCBoZXIgbGltYnMuPC9wPjxwPk9uZSBkYXksIGFzIHNoZSBzd3VuZyBoZXIgZHVsbGVkIGJsYWRlIGFnYWluc3QgdGhhdCBhbmNpZW50IHRyZWUsIHNoZSBwb3VyZWQgZXZlcnkgb3VuY2Ugb2YgaGVyIHllYXJuaW5nIGFuZCB3aWxscG93ZXIgaW50byBoZXIgc3RyaWtlLiAmbmJzcDtUaGUgZmFtaWxpYXIgc3VyZ2UgcmFuIHRocm91Z2ggaGVyIGFzIHRoZSBleHBsb3NpdmUgZW5lcmd5IGZsb29kZWQgaGVyIGJvZHksIGV4YWN0bHkgYXMgaXQgaGFkIGRvbmUgYWxvbmdzaWRlIGhlciBNb3RoZXIuICZuYnNwO0luIGEgdGh1bmRlcm91cyBjcmFzaCwgdGhlIG1pZ2h0eSB0cmVlIHRvcHBsZWQuPC9wPjxwPkZyb20gdGhhdCBkYXkgZm9yd2FyZCwgc2hlIHB1cnN1ZWQgdGhhdCBlbHVzaXZlIGZlZWxpbmcuICZuYnNwO1NoZSB0cmFpbmVkIHJlbGVudGxlc3NseSB1bnRpbCBzaGUgbWFzdGVyZWQgdGhlIGFydCBvZiAiaW50ZXJuYWwgbWFnaWMiIHdoaWNoIHdvdWxkIGJlIGtub3duIGxhdGVyIGFzIGtpLiAmbmJzcDtTb29uIGFmdGVyIHRoYXQgc2hlIGpvaW5lZCBoZXIgZmF0aGVyJ3MgYWR2ZW50dXJlcyBhdCBsYXN0LCBncm93aW5nIGFuZCBkZXZlbG9waW5nIHVudGlsIHNoZSBlbWJhcmtlZCBvbiBoZXIgb3duIGpvdXJuZXlzLCBtYWtpbmcgYSBuYW1lIGZvciBoZXJzZWxmIHdoZXJldmVyIHNoZSB3ZW50ICJGYXl0bywgdGhlIGZlbWFsZSBhZHZlbnR1cmVyLiI8L3A+PHA+VG8gdGhpcyBkYXksIGFkdmVudHVyZXJzIHN0aWxsIHByYWN0aWNlIHRoZSBza2lsbHMgRmF5dG8gWmhlbHRpIHBlcmZlY3RlZCBsb25nIGFnb+KAlGEgbWFydGlhbCBhcnQgYm9ybiBvZiBkZXRlcm1pbmF0aW9uIGFuZCBjb250cm9sIG9mIG9uZXMgc2VsZiwgbGV2ZWxpbmcgdGhlIHBsYXlpbmcgZmllbGQgZm9yIGFsbCB3aG8gcHJhY3RpY2UgaXQuICZuYnNwO0ZvbGxvd2luZyBGYXl0bydzIGV4YW1wbGUsIEFkdmVudHVyZXJzIGNvbnRpbnVlIHRvIHRyYWlu4oCUbGVhcGluZyB0byBleHRyYW9yZGluYXJ5IGhlaWdodHMsIG1vbGRpbmcgbWFuYSB0byBleHRlbmQgdGhlaXIgcmVhY2gsIHByb2plY3RpbmcgdGhlaXIgYXVyYSBsaWtlIGlyb24uLi4gYWxsIHdoaWxlIG1haW50YWluaW5nIHBlcmZlY3QgY29tcG9zdXJlLiAmbmJzcDsgQWx0aG91Z2ggdGhlIGFuY2llbnQgbWFydGlhbCBhcnQgcmVtYWlucyBuYW1lbGVzcywgaXRzIHRlYWNoZXMgYXJlIGRpbGlnZW50bHkgcGFzc2VkIGRvd24gdG8gZXZlcnkgYXNwaXJpbmcgYWR2ZW50dXJlciwgc2VydmluZyBhcyBhIHNvbGlkIGZvdW5kYXRpb24gZm9yIGZ1dHVyZSBkZXZlbG9wbWVudC48L3A+';

describe('isLikelyBase64Html', () => {
  it('detects real Base64-encoded HTML from the v0.13.3 exports', () => {
    expect(isLikelyBase64Html(AEROMANCER_REQ)).toBe(true);
    expect(isLikelyBase64Html(SWORD_PALADIN_REQ)).toBe(true);
    expect(isLikelyBase64Html(NONE_REQ)).toBe(true);
    expect(isLikelyBase64Html(PIPOLTR)).toBe(true);
    expect(isLikelyBase64Html(ADVENTURER_KIT)).toBe(true);
    expect(isLikelyBase64Html(ALCHEMY_TABLE)).toBe(true);
    expect(isLikelyBase64Html(FAYTO)).toBe(true);
  });

  it('detects Base64-encoded plain text (not just HTML)', () => {
    expect(isLikelyBase64Html(ARCHER_REQ)).toBe(true);
    expect(isLikelyBase64Html(AEROMASTER_REQ)).toBe(true);
    expect(isLikelyBase64Html(BERSERKER_REQ)).toBe(true);
  });

  it('tolerates whitespace inside Base64 values', () => {
    expect(isLikelyBase64Html('UmFuZ2Vy\nIG1hc3RlcmVkLg==')).toBe(true);
    expect(isLikelyBase64Html(`  ${ARCHER_REQ}  `)).toBe(true);
  });

  it('rejects plain English strings and short tokens', () => {
    for (const value of [
      'None', 'Passive', 'Special', 'Aeromancer', 'Adventurer', 'Ancient Marionette',
      'Must be a spiderfolk.', 'You gain +1 to Fitness.', 'Ranger mastered.',
      'Must be in Lone Wolf Stance.', 'Aerial Staff (Sparrow Model)'
    ]) {
      expect(isLikelyBase64Html(value)).toBe(false);
    }
  });

  it('rejects numbers, UUIDs and hex ids', () => {
    for (const value of ['1000', '1250', '500c', '20ft', '45ft', '10000000',
      '6a9e6882-2d5e-42e3-f51b-763600000001', '6a9e68822d5e42e3f51b7636']) {
      expect(isLikelyBase64Html(value)).toBe(false);
    }
  });

  it('rejects null/undefined/empty/non-string values', () => {
    expect(isLikelyBase64Html(null)).toBe(false);
    expect(isLikelyBase64Html(undefined)).toBe(false);
    expect(isLikelyBase64Html('')).toBe(false);
    expect(isLikelyBase64Html('   ')).toBe(false);
    expect(isLikelyBase64Html(42)).toBe(false);
  });

  it('rejects raw HTML and already-decoded text', () => {
    expect(isLikelyBase64Html('<p>Human.</p>')).toBe(false);
    expect(isLikelyBase64Html('Any class mastered or Wind mastered.')).toBe(false);
  });
});

describe('decodeBase64IfEncoded', () => {
  it('decodes Base64 HTML to its UTF-8 text', () => {
    expect(decodeBase64IfEncoded(AEROMANCER_REQ)).toBe('<p>Any class mastered or Wind mastered.</p>');
    expect(decodeBase64IfEncoded(SWORD_PALADIN_REQ)).toBe('<p>Human.</p>');
    expect(decodeBase64IfEncoded(NONE_REQ)).toBe('<p>None</p>');
  });

  it('decodes Base64 plain text', () => {
    expect(decodeBase64IfEncoded(ARCHER_REQ)).toBe('Ranger mastered.');
    expect(decodeBase64IfEncoded(AEROMASTER_REQ)).toBe('Aeromancer mastered.');
    expect(decodeBase64IfEncoded(BERSERKER_REQ)).toBe('Any class mastered.');
  });

  it('decodes Base64 wrapped in whitespace', () => {
    expect(decodeBase64IfEncoded(`\n  ${SWORD_PALADIN_REQ}\n`)).toBe('<p>Human.</p>');
  });

  it('trims plain strings', () => {
    expect(decodeBase64IfEncoded('  Ranger mastered.  ')).toBe('Ranger mastered.');
    expect(decodeBase64IfEncoded('None')).toBe('None');
    expect(decodeBase64IfEncoded('<p>Human.</p>')).toBe('<p>Human.</p>');
  });

  it('returns "" for null/undefined/empty/whitespace values', () => {
    expect(decodeBase64IfEncoded(null)).toBe('');
    expect(decodeBase64IfEncoded(undefined)).toBe('');
    expect(decodeBase64IfEncoded('')).toBe('');
    expect(decodeBase64IfEncoded('   ')).toBe('');
  });

  it('stringifies non-string values', () => {
    expect(decodeBase64IfEncoded(42)).toBe('42');
  });
});

describe('htmlToPlainText', () => {
  it('preserves paragraph breaks', () => {
    expect(htmlToPlainText('<p>First.</p><p>Second.</p>')).toBe('First.\n\nSecond.');
    expect(htmlToPlainText('<div>One</div><div>Two</div>')).toBe('One\n\nTwo');
  });

  it('converts <br> and <hr> variants to newlines', () => {
    expect(htmlToPlainText('Line one<br>Line two')).toBe('Line one\nLine two');
    expect(htmlToPlainText('Line one<br/>Line two')).toBe('Line one\nLine two');
    expect(htmlToPlainText('Line one<br />Line two')).toBe('Line one\nLine two');
    expect(htmlToPlainText('Above<hr>Below')).toBe('Above\nBelow');
  });

  it('renders <li> items as Markdown bullets and keeps lists tight', () => {
    expect(htmlToPlainText('<ul><li>Alpha</li><li>Beta</li></ul>')).toBe('- Alpha\n- Beta');
    expect(htmlToPlainText('<ol><li>Alpha</li><li>Beta</li></ol>')).toBe('- Alpha\n- Beta');
  });

  it('separates list blocks from surrounding paragraphs', () => {
    expect(htmlToPlainText('<p>Text</p><ul><li>A</li></ul>')).toBe('Text\n\n- A');
  });

  it('keeps headings on their own lines', () => {
    expect(htmlToPlainText('<h2>Title</h2><p>Body</p>')).toBe('Title\n\nBody');
  });

  it('decodes common HTML entities', () => {
    expect(htmlToPlainText('<p>Tap&nbsp;here</p>')).toBe('Tap here');
    expect(htmlToPlainText('Rider &amp; Mount')).toBe('Rider & Mount');
    expect(htmlToPlainText('5d6-&gt;6d6')).toBe('5d6->6d6');
    expect(htmlToPlainText('&lt;30')).toBe('<30');
    expect(htmlToPlainText('&quot;quoted&quot;')).toBe('"quoted"');
    expect(htmlToPlainText('&#39;')).toBe("'");
    expect(htmlToPlainText('&apos;')).toBe("'");
    expect(htmlToPlainText('a&mdash;b&ndash;c')).toBe('a\u2014b\u2013c');
  });

  it('decodes numeric and hex entities', () => {
    expect(htmlToPlainText('&#8212;&#x2014;')).toBe('\u2014\u2014');
    expect(htmlToPlainText('A&#160;B')).toBe('A B');
    expect(htmlToPlainText('&#x27;')).toBe("'");
  });

  it('leaves unknown and malformed entities intact', () => {
    expect(htmlToPlainText('Rider &foo; Mount')).toBe('Rider &foo; Mount');
    expect(htmlToPlainText('&#999999999;')).toBe('&#999999999;');
  });

  it('decodes entities after stripping tags so "&lt;5" survives', () => {
    expect(htmlToPlainText('<td>HP</td><td>&lt;5</td>')).toBe('HP | <5');
  });

  it('renders stat-table rows with | separators', () => {
    const html = '<table><tr><td>HP</td><td>&lt;5</td><td>20</td></tr>'
      + '<tr><td>Focus</td><td>&lt;3</td></tr></table>';
    expect(htmlToPlainText(html)).toBe('HP | <5 | 20\n\nFocus | <3');
  });

  it('strips inline tags and keeps their text', () => {
    expect(htmlToPlainText('<strong>Bold</strong> and <i>italic</i>')).toBe('Bold and italic');
    expect(htmlToPlainText('<a href="https://example.com">Link</a>')).toBe('Link');
  });

  it('strips comments', () => {
    expect(htmlToPlainText('<p>A<!-- secret -->B</p>')).toBe('A B');
  });

  it('collapses excessive whitespace and >2 newlines, trims ends', () => {
    expect(htmlToPlainText('  lots   of    space  ')).toBe('lots of space');
    expect(htmlToPlainText('<p>A</p><p></p><p></p><p>B</p>')).toBe('A\n\nB');
    expect(htmlToPlainText('\n\n\n\nX\n\n\n\n')).toBe('X');
  });

  it('returns "" for null/undefined', () => {
    expect(htmlToPlainText(null)).toBe('');
    expect(htmlToPlainText(undefined)).toBe('');
  });

  it('preserves literal Unicode (curly quotes, em dashes)', () => {
    expect(htmlToPlainText('<p>\u201cWhat do you think?\u201d</p>')).toBe('\u201cWhat do you think?\u201d');
    expect(htmlToPlainText('arts\u2014which')).toBe('arts\u2014which');
  });

  it('is idempotent on real v0.13.3 samples', () => {
    for (const sample of [PIPOLTR, ADVENTURER_KIT, ALCHEMY_TABLE, FAYTO, AEROMANCER_REQ]) {
      const once = htmlToPlainText(decodeBase64IfEncoded(sample));
      expect(htmlToPlainText(once)).toBe(once);
    }
  });
});

describe('decodeLyrianText', () => {
  it('decodes Base64 HTML into clean plain text', () => {
    expect(decodeLyrianText(AEROMANCER_REQ)).toBe('Any class mastered or Wind mastered.');
    expect(decodeLyrianText(SWORD_PALADIN_REQ)).toBe('Human.');
    expect(decodeLyrianText(NONE_REQ)).toBe('None');
  });

  it('decodes Base64 plain text', () => {
    expect(decodeLyrianText(ARCHER_REQ)).toBe('Ranger mastered.');
    expect(decodeLyrianText(AEROMASTER_REQ)).toBe('Aeromancer mastered.');
    expect(decodeLyrianText(BERSERKER_REQ)).toBe('Any class mastered.');
  });

  it('normalizes raw (non-Base64) HTML', () => {
    expect(decodeLyrianText('<p>A&nbsp;B</p><ul><li>C</li></ul>')).toBe('A B\n\n- C');
  });

  it('passes plain strings through trimmed', () => {
    expect(decodeLyrianText('  Must be a spiderfolk.  ')).toBe('Must be a spiderfolk.');
    expect(decodeLyrianText('Passive')).toBe('Passive');
  });

  it('returns "" for null/undefined/empty', () => {
    expect(decodeLyrianText(null)).toBe('');
    expect(decodeLyrianText(undefined)).toBe('');
    expect(decodeLyrianText('')).toBe('');
  });

  it('converts the Pipoltr breakthrough list to clean bullets', () => {
    expect(decodeLyrianText(PIPOLTR)).toBe(
      '- Appearance: Pipoltr appears as a giant scarab beetle whose carapace glints '
      + 'with a metallic sheen like burnished bronze and emerald green. His presence '
      + 'is both otherworldly and ancient, curved antennae sprout from his head that '
      + 'can detect the health of plants. His compound eyes shine like brilliant gems.\n'
      + '- Desires: Pipoltr\u2019s desire is the health of nature.\n'
      + '- Pact Cost: 1 Maximum Mana.\n'
      + '- Attunement Cost: None\n'
      + '- Re-Summon Eidolon: Character must spend an EP to perform 1 day of '
      + 'gardening work before resummoning Pipoltr.\n\n'
      + 'When you contract Pipoltr, you are able to attune to it. While attuned, you '
      + 'gain access the Vine Wall Cover ability through your Channel Eidolon ability. '
      + 'You summon the Rhinoceros Beetle for your Lesser Eidolon and Pipoltr for your '
      + 'Eidolon. (The stats for these are listed under monsters.)'
    );
  });

  it('converts the Adventurer\u2019s Kit description cleanly', () => {
    const text = decodeLyrianText(ADVENTURER_KIT);
    expect(text).toContain(
      'Adventuring kits contain all of the basic tools for adventuring. '
      + 'Included in the kit: Backpack, Flint and steel, Rope, Notebook, Pen, '
      + 'Compass, Bedroll, Torches, Hand Mirror.'
    );
    expect(text).toContain('\n\nEffect: You can use the items for their various purposes within reason.');
    expect(text).not.toMatch(/<\/?[a-zA-Z!]/);
  });

  it('converts the alchemy table with | rows and flattened nested lists', () => {
    const text = decodeLyrianText(ALCHEMY_TABLE);
    expect(text).toContain('Alchemy Herbs:');
    expect(text).toContain('Rarity | Fire | Water | Earth | Wind | Arcane');
    expect(text).toContain('Common | 60 Clim | 50 Clim | 55 Clim | 55 Clim | 65 Clim');
    expect(text).toContain('Supreme | 1200 Clim | 1000 Clim | 1100 Clim | 1100 Clim | 1300 Clim');
    expect(text).toContain("- Small Herb Mix\n- Required extra's: 2x recipe's original cost.");
    expect(text).not.toContain('&nbsp;');
    expect(text).not.toMatch(/<\/?[a-zA-Z!]/);
  });

  it('converts the Fayto Zhelti description, keeping &nbsp; and Unicode clean', () => {
    const text = decodeLyrianText(FAYTO);
    expect(text.startsWith('Legends have it that Fayto Zhelti was the first true adventurer')).toBe(true);
    expect(text).toContain('the art of "internal magic" which would be known later as ki.');
    expect(text).toContain('arcane arts\u2014which at the time');
    expect(text).not.toContain('&nbsp;');
    expect(text).not.toContain('\u00A0');
  });

  it('is idempotent: decodeLyrianText(decodeLyrianText(x)) === decodeLyrianText(x)', () => {
    for (const sample of [PIPOLTR, ADVENTURER_KIT, ALCHEMY_TABLE, FAYTO,
      AEROMANCER_REQ, ARCHER_REQ, NONE_REQ, 'Must be a spiderfolk.']) {
      const once = decodeLyrianText(sample);
      expect(decodeLyrianText(once)).toBe(once);
    }
  });
});

describe('slugifyLyrian', () => {
  it('slugifies real v0.13.3 names deterministically', () => {
    expect(slugifyLyrian('Aeromancer')).toBe('aeromancer');
    expect(slugifyLyrian("Adventurer's Kit")).toBe('adventurers-kit');
    expect(slugifyLyrian('Aerial Staff (Sparrow Model)')).toBe('aerial-staff-sparrow-model');
    expect(slugifyLyrian('8 Eyes (Spiderfolk)')).toBe('8-eyes-spiderfolk');
    expect(slugifyLyrian('Angelblooded (Human) (Restricted)')).toBe('angelblooded-human-restricted');
    expect(slugifyLyrian('Divine Arms')).toBe('divine-arms');
    expect(slugifyLyrian('Re-Summon Eidolon')).toBe('re-summon-eidolon');
    expect(slugifyLyrian('Block Crush')).toBe('block-crush');
  });

  it('handles curly apostrophes and accents', () => {
    expect(slugifyLyrian('Adventurer\u2019s Kit')).toBe('adventurers-kit');
    expect(slugifyLyrian("Alchemist's Alembic")).toBe('alchemists-alembic');
    expect(slugifyLyrian('Caf\u00e9 Flame')).toBe('cafe-flame');
  });

  it('returns "" for null/undefined/empty and is deterministic', () => {
    expect(slugifyLyrian(null)).toBe('');
    expect(slugifyLyrian(undefined)).toBe('');
    expect(slugifyLyrian('')).toBe('');
    expect(slugifyLyrian('   ')).toBe('');
    expect(slugifyLyrian('Aeromancer')).toBe(slugifyLyrian('Aeromancer'));
  });
});

// --- Corpus invariants (local wiki checkout; skipped in CI) ---------------

const WIKI_RAW_DIR = '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3';
const CORPUS_FILES = [
  'primary-races.json',
  'classes.json',
  'class-details.json',
  'true-abilities.json',
  'keywords.json',
  'breakthroughs.json'
];

function* walkStrings(value: unknown): Generator<string> {
  if (typeof value === 'string') {
    yield value;
  } else if (Array.isArray(value)) {
    for (const item of value) yield* walkStrings(item);
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) yield* walkStrings(item);
  }
}

const corpusAvailable = CORPUS_FILES.every((file) => existsSync(join(WIKI_RAW_DIR, file)));
const corpusDescribe = corpusAvailable ? describe : describe.skip;

corpusDescribe('v0.13.3 corpus invariants (local wiki checkout)', () => {
  it('decodeLyrianText is idempotent and tag/entity-free across every string field', () => {
    let checked = 0;
    let encoded = 0;
    for (const file of CORPUS_FILES) {
      const data = JSON.parse(readFileSync(join(WIKI_RAW_DIR, file), 'utf-8'));
      for (const value of walkStrings(data)) {
        const once = decodeLyrianText(value);
        expect(decodeLyrianText(once)).toBe(once);
        expect(once).not.toMatch(/<\/?[a-zA-Z!]/);
        if (isLikelyBase64Html(value)) encoded += 1;
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(18000);
    expect(encoded).toBeGreaterThan(2000);
  });
});
