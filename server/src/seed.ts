import mongoose, { Schema, type ObjectId } from 'mongoose';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { createAuth } from './config/auth.js';
import { CropModel } from './modules/crop/crop.model.js';
import type { ICrop } from './modules/crop/crop.model.js';
import { BatchModel } from './modules/batch/batch.model.js';
import type { IBatch } from './modules/batch/batch.model.js';
import { OrderModel } from './modules/order/order.model.js';
import type { IOrder } from './modules/order/order.model.js';
import type { OrderStatus, OrderPaymentStatus } from './modules/order/order.model.js';
import { PaymentModel } from './modules/payment/payment.model.js';
import type { IPayment } from './modules/payment/payment.model.js';
import type { IUser } from './modules/user/user.model.js';
import type { UserRole } from './modules/user/user.model.js';

/**
 * KrishiHaat Demo Seed Script
 * 
 * Provides:
 * - 1 Admin, 2 Verified Operators, 1 Buyer.
 * - 9 Crops across all categories.
 * - 12 Batches with various statuses.
 * - 4 Demo orders with payment records.
 */

const DEMO_PASSWORD = 'Password123'; // Standard password for all demo accounts

async function seed() {
  const CONFIRM_FLAG = process.argv.includes('--confirm');

  if (!CONFIRM_FLAG) {
    console.error('ERROR: Seed aborted. You must provide the --confirm flag.');
    console.log('Usage: npx tsx src/seed.ts --confirm');
    process.exit(1);
  }

  if (process.env.NODE_ENV === 'production') {
    console.error('ERROR: Seed script cannot be run in production environment.');
    process.exit(1);
  }

  console.log('Starting KrishiHaat demo seed...');

  try {
    await connectDatabase(env.mongodbUri);
    const auth = createAuth();

    // Demo accounts we manage (targeted cleanup only — never dropDatabase)
    const demoEmails = [
      'admin@krishihaat.com',
      'operator1@farm.com',
      'operator2@agri.com',
      'buyer1@gmail.com',
    ];

    console.log('Cleaning up existing demo records...');
    const existingUsers = await mongoose.connection.db!.collection('user')
      .find({ email: { $in: demoEmails } })
      .toArray();
    const userIds = existingUsers.map(u => u._id.toString());

    // Remove Better Auth sessions and accounts for these users
    await mongoose.connection.db!.collection('session').deleteMany({ userId: { $in: userIds } });
    await mongoose.connection.db!.collection('account').deleteMany({ userId: { $in: userIds } });
    await mongoose.connection.db!.collection('user').deleteMany({ email: { $in: demoEmails } });

    // Remove demo business data by operator email / buyer email (targeted, repeatable)
    await BatchModel.deleteMany({ operatorEmail: { $in: ['operator1@farm.com', 'operator2@agri.com'] } });
    await CropModel.deleteMany({ name: { $in: [
      'Rajshahi Himsagar Mango', 'Dinajpur Lychee', 'Chandpur Hilsa',
      'Panchagarh Black Cumin', 'Naogaon Nazirshail Rice', 'Munshiganj Cauliflower',
      'Sundarbans Honey', 'Gazipur Jackfruit', 'Sylhet Pineapple'
    ] } });
    await OrderModel.deleteMany({ buyerEmail: 'buyer1@gmail.com' });
    await PaymentModel.deleteMany({ buyerEmail: 'buyer1@gmail.com' });

    console.log('Creating demo users...');

    const createUser = async (
      name: string,
      email: string,
      role: UserRole,
      farmName?: string,
    ): Promise<IUser> => {
      const result = await auth.api.signUpEmail({
        body: {
          email,
          password: DEMO_PASSWORD,
          name,
          ...(farmName ? { farmName } : {}),
        } as any,
      });

      if (!result || !result.user) {
        throw new Error(`Failed to create user: ${email}`);
      }

      // Directly set role and verification (Better Auth hook runs on HTTP path only;
      // the seed script runs outside a request so we set these explicitly).
      const created = await mongoose.connection.db!.collection<IUser>('user').findOneAndUpdate(
        { email },
        {
          $set: {
            role,
            isVerified: role === 'admin' || role === 'operator',
            district: 'Dhaka',
            phone: '+8801711111111',
          },
        },
        { returnDocument: 'after' },
      );

      if (!created) {
        throw new Error(`Failed to update user record: ${email}`);
      }

      return created;
    };

    const adminUser = await createUser('Platform Admin', 'admin@krishihaat.com', 'admin');
    const operator1 = await createUser('Rahim Uddin', 'operator1@farm.com', 'operator', 'Rahim Agro Farm');
    const operator2 = await createUser('Karim Ahmed', 'operator2@agri.com', 'operator', 'North Bengal Seedlings');
    const buyer1 = await createUser('City Buyer', 'buyer1@gmail.com', 'user');

    console.log('Creating crops...');
    const crops = await CropModel.insertMany([
      { name: 'Rajshahi Himsagar Mango', category: 'Fruit', image: 'https://images.unsplash.com/photo-1553279768-865429fa0078', isActive: true },
      { name: 'Dinajpur Lychee', category: 'Fruit', image: 'https://images.unsplash.com/photo-1615485290382-441e4d0c9cb5', isActive: true },
      { name: 'Chandpur Hilsa', category: 'Fish', image: 'https://images.unsplash.com/photo-1534604973900-c43ab4c2e0ab', isActive: true },
      { name: 'Panchagarh Black Cumin', category: 'Spice', image: 'https://images.unsplash.com/photo-1506368249639-73a05d6f6488', isActive: true },
      { name: 'Naogaon Nazirshail Rice', category: 'Rice & Grain', image: 'https://images.unsplash.com/photo-1586201327693-86d3ad67abb4', isActive: true },
      { name: 'Munshiganj Cauliflower', category: 'Vegetable', image: 'https://images.unsplash.com/photo-1568584711075-3d021a7c3ec3', isActive: true },
      { name: 'Sundarbans Honey', category: 'Honey & Dairy', image: 'https://images.unsplash.com/photo-1587049352846-4a222e784d38', isActive: true },
      { name: 'Gazipur Jackfruit', category: 'Fruit', image: 'https://images.unsplash.com/photo-1590779033100-9f60702a053b', isActive: true },
      { name: 'Sylhet Pineapple', category: 'Fruit', image: 'https://images.unsplash.com/photo-1550258114-b834e70e9be1', isActive: true },
    ]) as ICrop[];

    const crop = (index: number): ICrop => crops[index]!;

    console.log('Creating batches...');
    const batchData: Omit<IBatch, '_id' | 'createdAt'>[] = [
      {
        cropId: crop(0)._id as any, cropName: crop(0).name, category: crop(0).category,
        title: 'Premium Himsagar Mango - First Harvest', description: 'Sweet and aromatic Himsagar mangoes from Rajshahi.',
        image: crop(0).image, district: 'Rajshahi', harvestDate: new Date('2027-06-10'),
        totalKg: 2000, availableKg: 1500, pricePerKg: 120, minOrderKg: 5, deliveryCharge: 150,
        status: 'open', operatorName: operator1.name, operatorEmail: operator1.email, farmName: operator1.farmName ?? 'Rahim Agro Farm',
      },
      {
        cropId: crop(1)._id as any, cropName: crop(1).name, category: crop(1).category,
        title: 'Juicy Bedana Lychee', description: 'Large and sweet Bedana lychees from Dinajpur orchards.',
        image: crop(1).image, district: 'Dinajpur', harvestDate: new Date('2027-05-20'),
        totalKg: 1000, availableKg: 0, pricePerKg: 450, minOrderKg: 2, deliveryCharge: 200,
        status: 'open', operatorName: operator1.name, operatorEmail: operator1.email, farmName: operator1.farmName ?? 'Rahim Agro Farm',
      },
      {
        cropId: crop(2)._id as any, cropName: crop(2).name, category: crop(2).category,
        title: 'Fresh Padma Ilish (Hilsa)', description: 'Silver Hilsa caught fresh from the Padma river in Chandpur.',
        image: crop(2).image, district: 'Chandpur', harvestDate: new Date('2027-08-15'),
        totalKg: 500, availableKg: 500, pricePerKg: 1600, minOrderKg: 1, deliveryCharge: 100,
        status: 'open', operatorName: operator2.name, operatorEmail: operator2.email, farmName: operator2.farmName ?? 'North Bengal Seedlings',
      },
      {
        cropId: crop(4)._id as any, cropName: crop(4).name, category: crop(4).category,
        title: 'Organic Nazirshail Rice', description: 'Long-grain Nazirshail rice, traditionally grown and processed.',
        image: crop(4).image, district: 'Naogaon', harvestDate: new Date('2027-11-30'),
        totalKg: 5000, availableKg: 5000, pricePerKg: 85, minOrderKg: 25, deliveryCharge: 300,
        status: 'open', operatorName: operator2.name, operatorEmail: operator2.email, farmName: operator2.farmName ?? 'North Bengal Seedlings',
      },
      {
        cropId: crop(6)._id as any, cropName: crop(6).name, category: crop(6).category,
        title: 'Natural Sundarbans Honey', description: 'Pure Khalsi flower honey collected from the deep Sundarbans.',
        image: crop(6).image, district: 'Satkhira', harvestDate: new Date('2027-04-05'),
        totalKg: 200, availableKg: 50, pricePerKg: 1200, minOrderKg: 1, deliveryCharge: 80,
        status: 'dispatched', operatorName: operator1.name, operatorEmail: operator1.email, farmName: operator1.farmName ?? 'Rahim Agro Farm',
      },
      {
        cropId: crop(5)._id as any, cropName: crop(5).name, category: crop(5).category,
        title: 'Winter Cauliflower', description: 'Fresh and pesticide-free cauliflowers from Munshiganj.',
        image: crop(5).image, district: 'Munshiganj', harvestDate: new Date('2026-12-15'),
        totalKg: 1500, availableKg: 0, pricePerKg: 40, minOrderKg: 10, deliveryCharge: 120,
        status: 'delivered', operatorName: operator2.name, operatorEmail: operator2.email, farmName: operator2.farmName ?? 'North Bengal Seedlings',
      },
      {
        cropId: crop(3)._id as any, cropName: crop(3).name, category: crop(3).category,
        title: 'Aromatic Black Cumin', description: 'High-quality black cumin seeds from the northern districts.',
        image: crop(3).image, district: 'Panchagarh', harvestDate: new Date('2027-02-28'),
        totalKg: 300, availableKg: 300, pricePerKg: 600, minOrderKg: 0.5, deliveryCharge: 50,
        status: 'open', operatorName: operator2.name, operatorEmail: operator2.email, farmName: operator2.farmName ?? 'North Bengal Seedlings',
      },
      {
        cropId: crop(7)._id as any, cropName: crop(7).name, category: crop(7).category,
        title: 'Gazipur Jackfruit - Early Season', description: 'Sweet and firm jackfruit segments, ready for pre-order.',
        image: crop(7).image, district: 'Gazipur', harvestDate: new Date('2027-06-25'),
        totalKg: 800, availableKg: 0, pricePerKg: 60, minOrderKg: 10, deliveryCharge: 150,
        status: 'open', operatorName: operator1.name, operatorEmail: operator1.email, farmName: operator1.farmName ?? 'Rahim Agro Farm',
      },
      {
        cropId: crop(8)._id as any, cropName: crop(8).name, category: crop(8).category,
        title: 'Sylhet Jalarip Pineapple', description: 'Sweet and juicy pineapples from the hills of Sylhet.',
        image: crop(8).image, district: 'Sylhet', harvestDate: new Date('2027-07-05'),
        totalKg: 1200, availableKg: 1200, pricePerKg: 80, minOrderKg: 5, deliveryCharge: 100,
        status: 'open', operatorName: operator2.name, operatorEmail: operator2.email, farmName: operator2.farmName ?? 'North Bengal Seedlings',
      },
      {
        cropId: crop(0)._id as any, cropName: crop(0).name, category: crop(0).category,
        title: 'Amrupali Mango - Late Variety', description: 'Sweet and fibreless Amrupali mangoes.',
        image: crop(0).image, district: 'Rajshahi', harvestDate: new Date('2027-07-15'),
        totalKg: 1500, availableKg: 1500, pricePerKg: 150, minOrderKg: 5, deliveryCharge: 150,
        status: 'open', operatorName: operator1.name, operatorEmail: operator1.email, farmName: operator1.farmName ?? 'Rahim Agro Farm',
      },
      {
        cropId: crop(5)._id as any, cropName: crop(5).name, category: crop(5).category,
        title: 'Munshiganj Potato - Bulk', description: 'Freshly harvested potatoes, ideal for long-term storage.',
        image: 'https://images.unsplash.com/photo-1518977676601-b53f02ac6d31', district: 'Munshiganj', harvestDate: new Date('2027-03-10'),
        totalKg: 10000, availableKg: 10000, pricePerKg: 25, minOrderKg: 50, deliveryCharge: 500,
        status: 'cancelled', operatorName: operator2.name, operatorEmail: operator2.email, farmName: operator2.farmName ?? 'North Bengal Seedlings',
      },
      {
        cropId: crop(2)._id as any, cropName: crop(2).name, category: crop(2).category,
        title: 'Large Ilish - Family Pack', description: 'Specially selected large Hilsa fish (1.5kg+ each).',
        image: crop(2).image, district: 'Chandpur', harvestDate: new Date('2027-08-20'),
        totalKg: 200, availableKg: 200, pricePerKg: 2200, minOrderKg: 1.5, deliveryCharge: 100,
        status: 'open', operatorName: operator2.name, operatorEmail: operator2.email, farmName: operator2.farmName ?? 'North Bengal Seedlings',
      }
    ];

    const batches = await BatchModel.insertMany(batchData);

    console.log('Creating demo orders and payments...');
    const deliveredBatch = batches.find((b: IBatch) => b.status === 'delivered')!;
    const dispatchedBatch = batches.find((b: IBatch) => b.status === 'dispatched')!;

    const createOrderRecord = async (
      batch: IBatch,
      quantity: number,
      orderStatus: OrderStatus,
      paymentStatus: OrderPaymentStatus,
    ) => {
      const amount = (batch.pricePerKg * quantity) + batch.deliveryCharge;
      const tran_id = `DEMO_${Math.random().toString(36).substring(2, 10).toUpperCase()}`;

      const order = await OrderModel.create({
        batchId: batch._id,
        batchTitle: batch.title,
        cropName: batch.cropName,
        image: batch.image,
        harvestDate: batch.harvestDate,
        operatorEmail: batch.operatorEmail,
        farmName: batch.farmName,
        buyerName: buyer1.name,
        buyerEmail: buyer1.email,
        buyerPhone: buyer1.phone ?? '+8801711111111',
        deliveryAddress: '123 Dhaka City Street, Apartment 4B',
        deliveryDistrict: buyer1.district ?? 'Dhaka',
        quantityKg: quantity,
        pricePerKg: batch.pricePerKg,
        deliveryCharge: batch.deliveryCharge,
        totalAmount: amount,
        status: orderStatus,
        paymentStatus: paymentStatus,
        tranId: tran_id,
      } as unknown as IOrder);

      if (paymentStatus === 'paid') {
        const payment: Omit<IPayment, '_id'> = {
          gateway: 'stripe',
          orderId: order._id as any,
          batchId: batch._id as any,
          tranId: tran_id,
          amount: amount,
          currency: 'BDT',
          status: 'VALID',
          gatewayStatus: 'succeeded',
          paymentMethod: 'card',
          buyerEmail: buyer1.email,
          operatorEmail: batch.operatorEmail,
          cropName: batch.cropName,
          refunds: [],
          createdAt: new Date(order.createdAt),
        };
        await PaymentModel.create(payment);
      }

      return order;
    };

    await createOrderRecord(deliveredBatch, 20, 'delivered', 'paid');
    await createOrderRecord(dispatchedBatch, 10, 'dispatched', 'paid');
    await createOrderRecord(batches[0] as IBatch, 5, 'confirmed', 'paid');
    await createOrderRecord(batches[2] as IBatch, 2, 'pending', 'unpaid');

    console.log('Seed completed successfully!');
    console.log(`- Created 4 users (1 admin, 2 operators, 1 buyer)`);
    console.log(`- Created ${crops.length} crops`);
    console.log(`- Created ${batches.length} batches`);
    console.log(`- Created 4 demo orders with payment history`);
    console.log('\nDemo Credentials:');
    console.log('Admin: admin@krishihaat.com / Password123');
    console.log('Operator: operator1@farm.com / Password123');
    console.log('Buyer: buyer1@gmail.com / Password123');

  } catch (error) {
    console.error('Seed failed:', error);
    process.exit(1);
  } finally {
    await disconnectDatabase();
  }
}

seed();
