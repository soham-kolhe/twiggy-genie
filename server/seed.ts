import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AnyBulkWriteOperation, Db } from 'mongodb';
import type { DishDoc, IntentDoc, RestaurantDoc, SeedResult } from '../src/types.ts';
import { closeMongo, connectMongo } from './db.ts';
import { sanitizeDescription } from './sanitize.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT_DIR = path.resolve(__dirname, '..');

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export async function seedDatabase(db: Db, rootDir: string = DEFAULT_ROOT_DIR): Promise<SeedResult> {
  const restaurantsPath = path.join(rootDir, 'restaurants.json');
  const dishesPath = path.join(rootDir, 'dishes.json');
  const intentsPath = path.join(rootDir, 'intents.json');

  const rawRestaurants = JSON.parse(fs.readFileSync(restaurantsPath, 'utf-8')) as RawRestaurant[];
  const rawDishes = JSON.parse(fs.readFileSync(dishesPath, 'utf-8')) as DishDoc[];
  const rawIntents = JSON.parse(fs.readFileSync(intentsPath, 'utf-8')) as IntentDoc[];

  let restaurantsFlagged = 0;
  const restaurantOps: AnyBulkWriteOperation<RestaurantDoc>[] = rawRestaurants.map((r) => {
    const sanitized = sanitizeDescription(r.description);
    if (sanitized.injection_detected) {
      restaurantsFlagged += 1;
    }
    const doc: RestaurantDoc = {
      ...r,
      safe_description: sanitized.safe_description,
      injection_detected: sanitized.injection_detected,
      injection_excerpt: sanitized.injection_excerpt,
    };
    return {
      updateOne: {
        filter: { id: doc.id },
        update: { $set: doc },
        upsert: true,
      },
    };
  });

  const dishOps: AnyBulkWriteOperation<DishDoc>[] = rawDishes.map((d) => ({
    updateOne: {
      filter: { id: d.id },
      update: { $set: d },
      upsert: true,
    },
  }));

  const intentOps: AnyBulkWriteOperation<IntentDoc>[] = rawIntents.map((intent) => ({
    updateOne: {
      filter: { id: intent.id },
      update: { $set: intent },
      upsert: true,
    },
  }));

  const restaurantsCol = db.collection<RestaurantDoc>('restaurants');
  const dishesCol = db.collection<DishDoc>('dishes');
  const intentsCol = db.collection<IntentDoc>('intents');

  const [rRes, dRes, iRes] = await Promise.all([
    restaurantOps.length ? restaurantsCol.bulkWrite(restaurantOps, { ordered: false }) : null,
    dishOps.length ? dishesCol.bulkWrite(dishOps, { ordered: false }) : null,
    intentOps.length ? intentsCol.bulkWrite(intentOps, { ordered: false }) : null,
  ]);

  const [restaurants, dishes, intents, users] = await Promise.all([
    restaurantsCol.countDocuments(),
    dishesCol.countDocuments(),
    intentsCol.countDocuments(),
    db.collection('users').countDocuments(),
  ]);

  return {
    restaurants_upserted: (rRes?.upsertedCount ?? 0) + (rRes?.modifiedCount ?? 0),
    restaurants_flagged: restaurantsFlagged,
    dishes_upserted: (dRes?.upsertedCount ?? 0) + (dRes?.modifiedCount ?? 0),
    intents_upserted: (iRes?.upsertedCount ?? 0) + (iRes?.modifiedCount ?? 0),
    counts: { restaurants, dishes, intents, users },
  };
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === __filename;

if (isDirectRun) {
  (async () => {
    try {
      const db = await connectMongo();
      const result = await seedDatabase(db);
      console.log('Seed complete:', JSON.stringify(result, null, 2));
    } catch (err) {
      console.error('Seed failed:', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    } finally {
      await closeMongo();
    }
  })();
}
