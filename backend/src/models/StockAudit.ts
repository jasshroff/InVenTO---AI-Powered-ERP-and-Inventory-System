import mongoose, { Schema, Document } from 'mongoose';

/**
 * A physical stock count: staff scan every piece on the shelves; anything the books say is in
 * stock but nobody scanned is "missing". Several counters can scan the same audit at once.
 */
export interface IAuditItem {
  inventory_id: mongoose.Types.ObjectId;
  item_code: string;
  item_name: string;
  category: string;
  purity: string;
  net_weight: number;
  huid: string;
  location: string;
  value: number;
}

export interface IStockAudit extends Document {
  audit_no: string;
  name: string;
  category: string; // '' = all categories
  location: string; // '' = every location
  status: 'open' | 'completed' | 'cancelled';
  notes: string;
  started_by_id: mongoose.Types.ObjectId;
  started_by_name: string;
  completed_at?: Date;
  completed_by_name: string;
  // Frozen when the audit is completed
  result?: {
    expected: number;
    found: number;
    missing: number;
    missing_weight: number;
    missing_value: number;
    on_approval: number;
    problems: number;
    missing_items: IAuditItem[];
  };
  createdAt: Date;
}

const AuditItemSchema = new Schema<IAuditItem>({
  inventory_id: { type: Schema.Types.ObjectId, ref: 'Inventory' },
  item_code: String, item_name: String, category: String, purity: String,
  net_weight: Number, huid: String, location: String, value: Number,
}, { _id: false });

const StockAuditSchema = new Schema<IStockAudit>({
  audit_no: { type: String, required: true, unique: true },
  name: { type: String, default: '' },
  category: { type: String, default: '' },
  location: { type: String, default: '' },
  status: { type: String, enum: ['open', 'completed', 'cancelled'], default: 'open' },
  notes: { type: String, default: '' },
  started_by_id: { type: Schema.Types.ObjectId, ref: 'User' },
  started_by_name: { type: String, default: '' },
  completed_at: { type: Date },
  completed_by_name: { type: String, default: '' },
  result: {
    expected: Number, found: Number, missing: Number, missing_weight: Number, missing_value: Number,
    on_approval: Number, problems: Number, missing_items: [AuditItemSchema],
  },
}, { timestamps: true });

// Only one count runs at a time, even if two managers press "Start" together
StockAuditSchema.index({ status: 1 }, { unique: true, partialFilterExpression: { status: 'open' } });

export type ScanResult = 'found' | 'duplicate' | 'unknown' | 'sold' | 'on_approval' | 'deleted' | 'out_of_scope';

export interface IAuditScan extends Document {
  audit_id: mongoose.Types.ObjectId;
  code: string;
  result: ScanResult;
  detail: string;
  inventory_id?: mongoose.Types.ObjectId;
  item_code: string;
  item_name: string;
  by_id: mongoose.Types.ObjectId;
  by_name: string;
  createdAt: Date;
}

const AuditScanSchema = new Schema<IAuditScan>({
  audit_id: { type: Schema.Types.ObjectId, ref: 'StockAudit', required: true, index: true },
  code: { type: String, default: '' },
  result: { type: String, enum: ['found', 'duplicate', 'unknown', 'sold', 'on_approval', 'deleted', 'out_of_scope'], required: true },
  detail: { type: String, default: '' },
  inventory_id: { type: Schema.Types.ObjectId, ref: 'Inventory' },
  item_code: { type: String, default: '' },
  item_name: { type: String, default: '' },
  by_id: { type: Schema.Types.ObjectId, ref: 'User' },
  by_name: { type: String, default: '' },
}, { timestamps: true });

// A piece counts once per audit, even if two counters scan it at the same moment
AuditScanSchema.index({ audit_id: 1, inventory_id: 1 }, { unique: true, partialFilterExpression: { result: 'found' } });

export const StockAudit = mongoose.model<IStockAudit>('StockAudit', StockAuditSchema);
export const AuditScan = mongoose.model<IAuditScan>('AuditScan', AuditScanSchema);
