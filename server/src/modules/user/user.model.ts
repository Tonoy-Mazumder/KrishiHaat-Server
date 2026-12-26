import mongoose, { Schema, type Model } from 'mongoose';

/**
 * Allowed user roles in KrishiHaat.
 */
export type UserRole = 'user' | 'operator' | 'admin';

/**
 * Read-only TypeScript representation of a document in Better Auth's `user` collection (D1).
 * Note: Better Auth owns all writes, credentials, and `createdAt`/`updatedAt` timestamps (D8A, D12).
 */
export interface IUser {
  _id: mongoose.Types.ObjectId | string;
  name: string;
  email: string;
  image?: string | null;
  role: UserRole;
  phone?: string | null;
  district?: string | null;
  address?: string | null;
  farmName?: string | null;
  isVerified: boolean;
  // Read-only view of Better Auth's createdAt; not declared in the schema (D8A).
  createdAt: Date | string;
}

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    image: { type: String, required: false },
    role: {
      type: String,
      enum: ['user', 'operator', 'admin'],
      required: true,
      default: 'user',
    },
    phone: { type: String, required: false },
    district: { type: String, required: false },
    address: { type: String, required: false },
    farmName: { type: String, required: false },
    isVerified: { type: Boolean, required: true, default: false },
  },
  {
    // D1: Map directly onto Better Auth's physical `user` collection
    collection: 'user',
    // D8A: Better Auth owns `createdAt` and `updatedAt` on `user`
    timestamps: false,
    strict: true,
  }
);

/**
 * Read-only Mongoose model for Better Auth's `user` collection.
 * Never use this model for writes (D12).
 */
export const UserModel: Model<IUser> =
  (mongoose.models['User'] as Model<IUser> | undefined) ??
  mongoose.model<IUser>('User', userSchema);
