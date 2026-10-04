import { IOutboxItem, Outbox } from './models';

/** Queue something for InvyoX Cloud. It is delivered by the connector, in order, once online. */
export const enqueue = (kind: IOutboxItem['kind'], payload: Record<string, unknown>) => Outbox.create({ kind, payload });

export const pendingCount = () => Outbox.countDocuments({ status: 'pending' });
