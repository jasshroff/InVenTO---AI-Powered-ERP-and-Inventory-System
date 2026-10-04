import mongoose, { Schema, Document } from 'mongoose';

/** An add-on installed on this store (signed InvyoX package + the owner's switch). */
export interface IPluginInstallation extends Document {
  plugin_id: string;
  version: string;
  manifest: any;
  code: string;
  code_sha256: string;
  signature: string;
  enabled: boolean;
}

const PluginInstallationSchema = new Schema<IPluginInstallation>({
  plugin_id: { type: String, required: true, unique: true },
  version: { type: String, required: true },
  manifest: { type: Schema.Types.Mixed, required: true },
  code: { type: String, required: true },
  code_sha256: { type: String, required: true },
  signature: { type: String, required: true },
  enabled: { type: Boolean, default: true },
}, { timestamps: true, collection: 'support_plugins', minimize: false });

export const PluginInstallation = mongoose.model<IPluginInstallation>('PluginInstallation', PluginInstallationSchema);
