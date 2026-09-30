import mongoose, { Schema, Document } from 'mongoose';

export interface IMessage extends Document {
  campaign_name: string;
  channel: 'sms' | 'whatsapp';
  template: string;
  message_body: string;
  recipients: {
    customer_id: mongoose.Types.ObjectId;
    name: string;
    phone: string;
    status: 'pending' | 'sent' | 'delivered' | 'failed';
    sent_at: Date;
    error: string;
  }[];
  total_recipients: number;
  sent_count: number;
  delivered_count: number;
  failed_count: number;
  segment: string;
  simulated: boolean;
  status: 'draft' | 'sending' | 'completed' | 'failed';
  scheduled_at: Date;
  created_by: mongoose.Types.ObjectId;
  created_by_name: string;
}

const RecipientSchema = new Schema({
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer' },
  name: String,
  phone: String,
  status: { type: String, enum: ['pending', 'sent', 'delivered', 'failed'], default: 'pending' },
  sent_at: Date,
  error: { type: String, default: '' },
}, { _id: false });

const MessageSchema = new Schema<IMessage>({
  campaign_name: { type: String, required: true },
  channel: { type: String, enum: ['sms', 'whatsapp'], default: 'sms' },
  template: { type: String, default: '' },
  message_body: { type: String, required: true },
  recipients: [RecipientSchema],
  total_recipients: { type: Number, default: 0 },
  sent_count: { type: Number, default: 0 },
  delivered_count: { type: Number, default: 0 },
  failed_count: { type: Number, default: 0 },
  segment: { type: String, default: 'all' },
  simulated: { type: Boolean, default: false },
  status: { type: String, enum: ['draft', 'sending', 'completed', 'failed'], default: 'draft' },
  scheduled_at: { type: Date },
  created_by: { type: Schema.Types.ObjectId, ref: 'User' },
  created_by_name: { type: String, default: '' },
}, { timestamps: true });

MessageSchema.index({ status: 1 });
MessageSchema.index({ createdAt: -1 });

export default mongoose.model<IMessage>('Message', MessageSchema);
