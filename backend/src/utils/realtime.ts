import { AuthRequest } from '../middleware/auth';

/**
 * Broadcast a change to every connected screen, tagged with who made it, so other
 * counters can refresh and show "Priya billed SGV/2026-27/0012".
 */
export const broadcast = (req: AuthRequest, event: string, payload: Record<string, any> = {}) => {
  const io = req.app.get('io');
  if (!io) return;
  io.emit(event, {
    ...payload,
    actor: req.user ? { id: req.user.id, name: req.user.full_name, role: req.user.role } : undefined,
    at: new Date().toISOString(),
  });
};

let server: any = null;

/** Called once at boot so code running outside a request (e.g. the support connector) can notify screens. */
export const setRealtimeServer = (io: any) => { server = io; };

/** Broadcast a change that no signed-in user made — e.g. InvyoX support acting in an approved session. */
export const broadcastSystem = (event: string, payload: Record<string, any> = {}) => {
  server?.emit(event, { ...payload, at: new Date().toISOString() });
};
