import mongoose, { Schema, Document } from 'mongoose';

export interface IInventory extends Document {
  item_code: string;
  barcode: string;
  category: 'gold' | 'silver' | 'diamond' | 'platinum';
  sub_category: string;
  item_name: string;
  description: string;
  huid: string;
  purity: string;
  gross_weight: number;
  net_weight: number;
  stone_weight: number;
  stone_value: number;
  wastage_pct: number;
  making_charge_type: 'per_gram' | 'fixed' | 'percentage';
  making_charge: number;
  
  // FIX: Added missing price/rate fields to the TypeScript Interface
  metal_rate?: number;
  cost_price?: number;
  selling_price?: number;

  quantity: number;
  min_stock_level: number;
  location: string;
  supplier: string;
  supplier_invoice: string;
  image_url: string;
  is_sold: boolean;
  on_approval: boolean;
  is_active: boolean;
  added_by: mongoose.Types.ObjectId;
  sold_date?: Date;      // Made optional
  sold_invoice?: mongoose.Types.ObjectId; // Made optional
}

const InventorySchema = new Schema<IInventory>({
  item_code: { type: String, required: true, unique: true },
  barcode: { type: String, default: '' },
  category: { type: String, enum: ['gold', 'silver', 'diamond', 'platinum'], required: true },
  sub_category: { type: String, default: 'other' },
  item_name: { type: String, required: true },
  description: { type: String, default: '' },
  huid: { type: String, default: '' },
  purity: { type: String, required: true },
  gross_weight: { type: Number, required: true },
  net_weight: { type: Number, required: true },
  
  // FIX: Changed default from '' to 0 for Number types
  stone_weight: { type: Number, default: 0 },
  stone_value: { type: Number, default: 0 },
  wastage_pct: { type: Number, default: 0, min: 0 },
  making_charge_type: { type: String, enum: ['per_gram', 'fixed', 'percentage'], default: 'per_gram' },
  making_charge: { type: Number, default: 0 },
  
  // FIX: Added missing price/rate fields to the Mongoose Schema
  metal_rate: { type: Number, default: 0 },
  cost_price: { type: Number, default: 0 },
  selling_price: { type: Number, default: 0 },

  quantity: { type: Number, default: 1 },
  min_stock_level: { type: Number, default: 1 },
  location: { type: String, default: '' },
  supplier: { type: String, default: '' },
  supplier_invoice: { type: String, default: '' },
  image_url: { type: String, default: '' },
  is_sold: { type: Boolean, default: false },
  on_approval: { type: Boolean, default: false },
  is_active: { type: Boolean, default: true },
  added_by: { type: Schema.Types.ObjectId, ref: 'User' },
  sold_date: { type: Date },
  sold_invoice: { type: Schema.Types.ObjectId, ref: 'Invoice' },
}, { timestamps: true });

// Indexes
// Removed redundant manual index for item_code as it has unique: true
InventorySchema.index({ category: 1, is_sold: 1 });
InventorySchema.index({ huid: 1 });
InventorySchema.index({ barcode: 1 });
InventorySchema.index({ item_name: 'text', item_code: 'text', huid: 'text' });

export default mongoose.model<IInventory>('Inventory', InventorySchema);