import mongoose, { Schema, Document } from 'mongoose';

export interface IActivity extends Document {
  user_id: mongoose.Types.ObjectId;
  user_name: string;
  action: string;
  entity_type: string;
  entity_id: mongoose.Types.ObjectId;
  description: string;
}

const ActivitySchema = new Schema<IActivity>({
  user_id: { type: Schema.Types.ObjectId, ref: 'User' },
  user_name: { type: String, required: true },
  action: { type: String, required: true },
  entity_type: { type: String, required: true },
  entity_id: { type: Schema.Types.ObjectId },
  description: { type: String, default: '' },
}, { timestamps: true });

ActivitySchema.index({ createdAt: -1 });

export default mongoose.model<IActivity>('Activity', ActivitySchema);
