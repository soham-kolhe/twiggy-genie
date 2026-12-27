import crypto from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  ALLOWED_ALLERGENS,
  ALLOWED_CITIES,
  normalizeDiet,
} from '../src/types.ts';
import type { SafeUser, TokenSummary, UserProfile } from '../src/types.ts';
import { getCollections } from './db.ts';
import type { SessionDoc, UserDoc } from './db.ts';

const TOKEN_TTL_DAYS = 7;

export interface AuthenticatedRequest extends Request {
  authUser?: SafeUser;
  authSessionId?: string;
}

const dietEnum = z
  .enum(['veg', 'jain', 'eggetarian', 'egg', 'nonveg'])
  .transform((v) => normalizeDiet(v));
const allergenEnum = z.enum(ALLOWED_ALLERGENS as [string, ...string[]]);
const cityEnum = z.enum(ALLOWED_CITIES as [string, ...string[]]);

const profileSchema = z.object({
  diet: dietEnum.optional(),
  allergens: z.array(allergenEnum).max(ALLOWED_ALLERGENS.length).optional(),
  city: cityEnum.optional(),
  budget: z.number().int().min(50).max(50000).nullable().optional(),
  address: z.string().trim().min(3).max(200).optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
});

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(160),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(80),
  profile: profileSchema.optional(),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(160),
  password: z.string().min(1).max(128),
  label: z.string().trim().min(1).max(60).optional(),
});

const createTokenSchema = z.object({
  label: z.string().trim().min(1).max(60),
});

function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) return reject(err);
      resolve(`scrypt$${salt}$${derived.toString('hex')}`);
    });
  });
}

function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') {
      return resolve(false);
    }
    const [, salt, expectedHex] = parts;
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) return resolve(false);
      const expected = Buffer.from(expectedHex, 'hex');
      if (expected.length !== derived.length) return resolve(false);
      resolve(crypto.timingSafeEqual(expected, derived));
    });
  });
}

export function hashBearerToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function generateBearerToken(): string {
  return `tg_${crypto.randomBytes(32).toString('base64url')}`;
}

export function toSafeUser(user: UserDoc): SafeUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    profile: {
      ...user.profile,
      diet: normalizeDiet(user.profile.diet),
      lat: typeof user.profile.lat === 'number' && Number.isFinite(user.profile.lat) ? user.profile.lat : null,
      lng: typeof user.profile.lng === 'number' && Number.isFinite(user.profile.lng) ? user.profile.lng : null,
    },
    created_at: user.created_at.toISOString(),
  };
}

function toTokenSummary(session: SessionDoc, currentSessionId?: string): TokenSummary {
  return {
    id: session.id,
    label: session.label,
    created_at: session.created_at.toISOString(),
    expires_at: session.expires_at.toISOString(),
    last_used_at: session.last_used_at ? session.last_used_at.toISOString() : null,
    is_current: currentSessionId ? session.id === currentSessionId : false,
  };
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export async function authenticateBearerToken(
  rawToken: string
): Promise<{ user: SafeUser; session: SessionDoc } | null> {
  const { sessions, users } = await getCollections();
  const tokenHash = hashBearerToken(rawToken);
  const session = await sessions.findOne({
    token_hash: tokenHash,
    expires_at: { $gt: new Date() },
  });
  if (!session) return null;

  const user = await users.findOne({ id: session.user_id });
  if (!user) return null;

  await sessions.updateOne(
    { id: session.id },
    { $set: { last_used_at: new Date() } }
  );

  return { user: toSafeUser(user), session };
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Authorization: Bearer token.' });
      return;
    }
    const auth = await authenticateBearerToken(token);
    if (!auth) {
      res.status(401).json({ error: 'Invalid or expired bearer token.' });
      return;
    }
    req.authUser = auth.user;
    req.authSessionId = auth.session.id;
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Authentication unavailable.';
    const status = message.includes('MONGODB_URI') ? 503 : 500;
    res.status(status).json({ error: message });
  }
}

async function issueSession(userId: string, label: string): Promise<{ token: string; session: SessionDoc }> {
  const { sessions } = await getCollections();
  const token = generateBearerToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  const session: SessionDoc = {
    id: `tok_${crypto.randomUUID()}`,
    user_id: userId,
    label,
    token_hash: hashBearerToken(token),
    created_at: now,
    expires_at: expiresAt,
    last_used_at: now,
  };
  await sessions.insertOne(session);
  return { token, session };
}

export const evalTokenRequestSchema = z.object({
  diet: dietEnum.default('veg'),
  allergens: z.array(allergenEnum).max(ALLOWED_ALLERGENS.length).default([]),
  city: cityEnum.default('Bengaluru'),
  budget: z.number().int().min(1).max(100000).nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
});

export async function createEvalUserAndToken(input: {
  diet: UserProfile['diet'];
  allergens: string[];
  city: string;
  budget?: number | null;
  lat?: number | null;
  lng?: number | null;
}): Promise<{ token: string; user: SafeUser }> {
  const { users } = await getCollections();
  const now = new Date();
  const unique = crypto.randomUUID();
  const profile: UserProfile = {
    diet: normalizeDiet(input.diet),
    allergens: [...new Set(input.allergens.map((a) => a.toLowerCase()))],
    city: input.city,
    budget: input.budget ?? null,
    address: `Eval Address, ${input.city}`,
    lat: typeof input.lat === 'number' && Number.isFinite(input.lat) ? input.lat : null,
    lng: typeof input.lng === 'number' && Number.isFinite(input.lng) ? input.lng : null,
  };

  // Unusable random password hash — eval accounts only authenticate via their issued bearer token
  const unusablePassword = crypto.randomBytes(32).toString('hex');
  const user: UserDoc = {
    id: `usr_eval_${unique}`,
    email: `eval-${unique}@eval.twiggy-genie.local`,
    name: `Eval User (${input.city})`,
    password_hash: await hashPassword(unusablePassword),
    profile,
    is_eval: true,
    created_at: now,
    updated_at: now,
  };

  await users.insertOne(user);
  const { token } = await issueSession(user.id, 'Eval token');
  return { token, user: toSafeUser(user) };
}

function handleDbError(res: Response, err: unknown): void {
  const message = err instanceof Error ? err.message : 'Database request failed.';
  if (message.includes('MONGODB_URI')) {
    res.status(503).json({ error: message });
    return;
  }
  res.status(500).json({ error: 'Unable to complete request. Check server logs.' });
}

export function createAuthRouter(): express.Router {
  const router = express.Router();

  router.post('/register', async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid registration details.',
      });
      return;
    }

    try {
      const { users } = await getCollections();
      const existing = await users.findOne({ email: parsed.data.email });
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const now = new Date();
      const profileInput = parsed.data.profile;
      const profile: UserProfile = {
        diet: (profileInput?.diet as UserProfile['diet']) ?? 'veg',
        allergens: [...new Set(profileInput?.allergens ?? [])],
        city: profileInput?.city ?? 'Bengaluru',
        budget: profileInput?.budget ?? null,
        address: profileInput?.address ?? 'Indiranagar, Bengaluru',
        lat: typeof profileInput?.lat === 'number' ? profileInput.lat : null,
        lng: typeof profileInput?.lng === 'number' ? profileInput.lng : null,
      };

      const user: UserDoc = {
        id: `usr_${crypto.randomUUID()}`,
        email: parsed.data.email,
        name: parsed.data.name,
        password_hash: await hashPassword(parsed.data.password),
        profile,
        created_at: now,
        updated_at: now,
      };

      await users.insertOne(user);
      const { token, session } = await issueSession(user.id, 'Web session');

      res.status(201).json({
        user: toSafeUser(user),
        token,
        token_summary: toTokenSummary(session, session.id),
      });
    } catch (err) {
      handleDbError(res, err);
    }
  });

  router.post('/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid email or password format.',
      });
      return;
    }

    try {
      const { users } = await getCollections();
      const user = await users.findOne({ email: parsed.data.email });
      if (!user) {
        res.status(401).json({ error: 'Incorrect email or password.' });
        return;
      }

      const ok = await verifyPassword(parsed.data.password, user.password_hash);
      if (!ok) {
        res.status(401).json({ error: 'Incorrect email or password.' });
        return;
      }

      const { token, session } = await issueSession(
        user.id,
        parsed.data.label ?? 'Web session'
      );

      res.json({
        user: toSafeUser(user),
        token,
        token_summary: toTokenSummary(session, session.id),
      });
    } catch (err) {
      handleDbError(res, err);
    }
  });

  router.post('/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { sessions } = await getCollections();
      if (req.authSessionId) {
        await sessions.deleteOne({ id: req.authSessionId, user_id: req.authUser!.id });
      }
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err);
    }
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.authUser });
  });

  router.patch('/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = profileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid profile update.',
      });
      return;
    }

    try {
      const { users } = await getCollections();
      const current = await users.findOne({ id: req.authUser!.id });
      if (!current) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }

      const nextProfile: UserProfile = {
        diet: (parsed.data.diet as UserProfile['diet']) ?? current.profile.diet,
        allergens: parsed.data.allergens
          ? [...new Set(parsed.data.allergens)]
          : current.profile.allergens,
        city: parsed.data.city ?? current.profile.city,
        budget:
          parsed.data.budget === undefined ? current.profile.budget : parsed.data.budget,
        address: parsed.data.address ?? current.profile.address,
        lat:
          parsed.data.lat === undefined
            ? (typeof current.profile.lat === 'number' ? current.profile.lat : null)
            : parsed.data.lat,
        lng:
          parsed.data.lng === undefined
            ? (typeof current.profile.lng === 'number' ? current.profile.lng : null)
            : parsed.data.lng,
      };

      await users.updateOne(
        { id: current.id },
        { $set: { profile: nextProfile, updated_at: new Date() } }
      );

      res.json({
        user: toSafeUser({
          ...current,
          profile: nextProfile,
          updated_at: new Date(),
        }),
      });
    } catch (err) {
      handleDbError(res, err);
    }
  });

  router.get('/tokens', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { sessions } = await getCollections();
      const list = await sessions
        .find({ user_id: req.authUser!.id, expires_at: { $gt: new Date() } })
        .sort({ created_at: -1 })
        .toArray();
      res.json({
        items: list.map((s) => toTokenSummary(s, req.authSessionId)),
      });
    } catch (err) {
      handleDbError(res, err);
    }
  });

  router.post('/tokens', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = createTokenSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a short token label (1–60 characters).' });
      return;
    }

    try {
      const { token, session } = await issueSession(req.authUser!.id, parsed.data.label);
      res.status(201).json({
        token,
        token_summary: toTokenSummary(session, req.authSessionId),
      });
    } catch (err) {
      handleDbError(res, err);
    }
  });

  router.delete('/tokens/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const tokenId = String(req.params.id ?? '').trim();
      if (!tokenId) {
        res.status(400).json({ error: 'Token ID is required.' });
        return;
      }
      const { sessions } = await getCollections();
      const deleted = await sessions.deleteOne({
        id: tokenId,
        user_id: req.authUser!.id,
      });
      if (deleted.deletedCount === 0) {
        res.status(404).json({ error: 'Token not found.' });
        return;
      }
      res.json({ ok: true, id: tokenId });
    } catch (err) {
      handleDbError(res, err);
    }
  });

  return router;
}
