import mongoose, { Schema, Document } from 'mongoose';

export interface IUser extends Document {
  employee_id: string;
  full_name: string;
  email: string;
  phone: string;
  password_hash: string;
  role: 'admin' | 'manager' | 'salesperson';
  avatar_url: string;
  is_active: boolean;
  last_login: Date;
  token_version: number; // bumped on password change / deactivation to sign out old sessions
  firebase_uid: string;
}

const UserSchema = new Schema<IUser>({
  employee_id: { type: String, required: true, unique: true },
  full_name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true },
  phone: { type: String, default: '' },
  password_hash: { type: String, required: true },
  role: { type: String, enum: ['admin', 'manager', 'salesperson'], default: 'salesperson' },
  avatar_url: { type: String, default: '' },
  is_active: { type: Boolean, default: true },
  last_login: { type: Date },
  token_version: { type: Number, default: 0 },
  firebase_uid: { type: String, default: '' },
}, { timestamps: true });

// Removed redundant manual index for employee_id as it has unique: true
export default mongoose.model<IUser>('User', UserSchema);