import { isDict, isName, type ParsedPdf } from './objects.js';
import { deref } from './parser.js';
import { SecurityError } from '../security.js';

export function isParsedPdfSigned(parsed: ParsedPdf): boolean {
  for (const [, io] of parsed.objects) {
    if (!isDict(io.object)) continue;
    const t = io.object.map.get('Type');
    if (isName(t) && t.name === 'Sig' && io.object.map.has('ByteRange') && io.object.map.has('Contents')) {
      return true;
    }
    const sub = io.object.map.get('Subtype');
    const ft = io.object.map.get('FT');
    if (isName(sub) && sub.name === 'Widget' && isName(ft) && ft.name === 'Sig') {
      const val = deref(parsed, io.object.map.get('V'));
      if (isDict(val) && val.map.has('ByteRange') && val.map.has('Contents')) {
        return true;
      }
    }
  }
  return false;
}

export function assertNotSignedForMutation(parsed: ParsedPdf, action: string, allowModifySigned?: boolean): void {
  if (allowModifySigned) return;
  if (isParsedPdfSigned(parsed)) {
    throw new SecurityError(
      `Refusing to ${action}: document carries a digital signature (/Type /Sig) that any byte modification would invalidate (pass allowModifySigned: true to override)`,
      'ONEX_SIGNED_DOCUMENT_IMMUTABLE',
    );
  }
}
