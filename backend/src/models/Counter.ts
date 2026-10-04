import mongoose, { Schema } from 'mongoose';

// Atomic sequence counters (invoice numbers, item codes, customer codes, tags).
const CounterSchema = new Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 },
});

const Counter = mongoose.model('Counter', CounterSchema);

export const nextSequence = async (key: string): Promise<number> => {
  const doc = await Counter.findOneAndUpdate(
    { _id: key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true },
  );
  return doc!.seq;
};

export default Counter;
