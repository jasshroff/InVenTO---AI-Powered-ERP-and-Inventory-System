import mongoose, { Schema, Document } from 'mongoose';

export interface ITag extends Document {
  tag_number: string;
  inventory_id: mongoose.Types.ObjectId;
  item_code: string;
  item_name: string;
  category: string;
  purity: string;
  gross_weight: number;
  net_weight: number;
  huid: string;
  making_charge: number;
  making_charge_type: string;
  stone_value: number;
  barcode_data: string;
  printed: boolean;
}

const TagSchema = new Schema<ITag>({
  tag_number: { type: String, required: true, unique: true },
  inventory_id: { type: Schema.Types.ObjectId, ref: 'Inventory', required: true },
  item_code: { type: String, required: true },
  item_name: { type: String, required: true },
  category: { type: String, required: true },
  purity: { type: String, default: '' },
  gross_weight: { type: Number, default: 0 },
  net_weight: { type: Number, default: 0 },
  huid: { type: String, default: '' },
  making_charge: { type: Number, default: 0 },
  making_charge_type: { type: String, default: 'per_gram' },
  stone_value: { type: Number, default: 0 },
  barcode_data: { type: String, default: '' },
  printed: { type: Boolean, default: false },
}, { timestamps: true });

// Removed redundant manual index for tag_number as it has unique: true
TagSchema.index({ inventory_id: 1 });

export default mongoose.model<ITag>('Tag', TagSchema);
