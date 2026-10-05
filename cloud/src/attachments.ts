import crypto from 'crypto';
import { ApiError, str } from './http';

/** Ticket attachments: type allow-list with magic-byte checks, size cap, safe filenames. */

export const ATTACHMENT_TYPES: Record<string, (b: Buffer) => boolean> = {
  'image/png': b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  'application/pdf': b => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'text/plain': b => !b.includes(0),
};
export const ATTACHMENT_MAX_BYTES = 2_500_000;
export const ATTACHMENTS_PER_TICKET = 20;

/** Decode and check an uploaded file (type allow-list, magic bytes, size). */
export const readAttachment = (b: any) => {
  const content_type = str(b?.content_type, 60).toLowerCase();
  const check = ATTACHMENT_TYPES[content_type];
  if (!check) throw new ApiError(400, 'invalid_request', 'Attach a PNG, JPEG, WebP, PDF or plain-text file.');
  const b64 = String(b?.data_base64 || '');
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(b64)) throw new ApiError(400, 'invalid_request', 'data_base64 must be base64.');
  const data = Buffer.from(b64, 'base64');
  if (!data.length) throw new ApiError(400, 'invalid_request', 'The file is empty.');
  if (data.length > ATTACHMENT_MAX_BYTES) throw new ApiError(413, 'payload_too_large', `Files can be at most ${ATTACHMENT_MAX_BYTES / 1_000_000} MB.`);
  if (!check(data)) throw new ApiError(400, 'invalid_request', 'The file content does not match its type.');
  const filename = (str(b?.filename, 120).replace(/[^\w.\- ()]/g, '_') || 'attachment').slice(0, 120);
  return { content_type, data, filename, size_bytes: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
};

export const attachmentMeta = (x: any) => ({
  attachment_id: x.attachment_id, ticket_id: x.ticket_id, filename: x.filename, content_type: x.content_type, size_bytes: x.size_bytes,
  source: x.source, uploaded_by: { kind: x.uploaded_by?.kind, name: x.uploaded_by?.name }, visibility: x.visibility, created_at: x.createdAt,
  consent: x.consent?.given_at ? { given_by: x.consent.given_by?.name, given_at: x.consent.given_at } : null,
});
