import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import { eq } from 'drizzle-orm';
import { createServer as createViteServer } from 'vite';
import { db } from './src/db/index.ts';
import { users } from './src/db/schema.ts';
import {
  clearUserCart,
  createOrderRecord,
  createProductRecord,
  deleteProductRecord,
  getAdminOverview,
  getAllOrdersAdmin,
  getOrdersForUser,
  getProductByIdOrSlug,
  getUserCart,
  hasAnyAdmin,
  listProducts,
  setCartItemQuantity,
  updateOrderStatusAdmin,
  updateProductRecord,
  upsertCartItem,
} from './src/db/repository.ts';
import {
  OWNER_ADMIN_EMAIL,
  createSessionToken,
  hashPassword,
  optionalAuth,
  requireAdmin,
  requireAuth,
  toPublicUser,
  verifyPassword,
  type AuthRequest,
} from './src/middleware/auth.ts';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env['PORT'] || 3000);
const VALID_ORDER_STATUSES = ['Confirmed', 'Processing', 'Shipped', 'Delivered', 'Cancelled'] as const;
const VALID_CATEGORIES = [
  'Lighting & Decor',
  'Bags & Leather',
  'Kitchen & Brew',
  'Tech & Timepieces',
] as const;

function isSafeImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/src/assets/')) return true;
  if (trimmed.startsWith('svg:')) return /^[a-z0-9-]+$/.test(trimmed.slice(4));
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'ShopEase API' });
  });

  app.get('/api/products', async (req, res) => {
    try {
      const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
      const category = typeof req.query['category'] === 'string' ? req.query['category'] : undefined;
      const featured = req.query['featured'] === 'true';
      const sort = typeof req.query['sort'] === 'string' ? req.query['sort'] : undefined;

      const items = await listProducts({ search, category, featured, sort });
      res.json({ products: items });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load products';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/products/:idOrSlug', async (req, res) => {
    try {
      const product = await getProductByIdOrSlug(req.params.idOrSlug);
      if (!product) {
        res.status(404).json({ error: 'Product not found.' });
        return;
      }
      res.json({ product });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load product';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/auth/register', async (req, res) => {
    try {
      const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (fullName.length < 2 || fullName.length > 80) {
        res.status(400).json({ error: 'Please enter your full name (2–80 characters).' });
        return;
      }
      if (!isValidEmail(email)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'Password must be at least 6 characters long.' });
        return;
      }

      const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
      if (existing.length > 0) {
        res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
        return;
      }

      const uid = `local:${crypto.randomUUID()}`;
      const passwordHash = hashPassword(password);
      const role = email === OWNER_ADMIN_EMAIL ? 'admin' : 'customer';

      const [created] = await db
        .insert(users)
        .values({
          uid,
          fullName,
          email,
          passwordHash,
          role,
        })
        .returning();

      const token = createSessionToken(created.id, created.uid);
      res.status(201).json({
        user: toPublicUser(created, 'password'),
        token,
      });
    } catch (error) {
      console.error('Register failed:', error);
      res.status(500).json({ error: 'Registration failed. Please try again.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!isValidEmail(email) || !password) {
        res.status(400).json({ error: 'Please enter both email and password.' });
        return;
      }

      const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
      const userRow = rows[0];
      if (!userRow || !userRow.passwordHash || !verifyPassword(password, userRow.passwordHash)) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const token = createSessionToken(userRow.id, userRow.uid);
      res.json({
        user: toPublicUser(userRow, 'password'),
        token,
      });
    } catch (error) {
      console.error('Login failed:', error);
      res.status(500).json({ error: 'Sign-in failed. Please try again.' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthRequest, res) => {
    res.json({ user: req.authUser });
  });

  app.put('/api/auth/profile', requireAuth, async (req: AuthRequest, res) => {
    try {
      const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
      const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim().slice(0, 30) : '';
      const address = typeof req.body?.address === 'string' ? req.body.address.trim().slice(0, 200) : '';
      const city = typeof req.body?.city === 'string' ? req.body.city.trim().slice(0, 80) : '';
      const postalCode =
        typeof req.body?.postalCode === 'string' ? req.body.postalCode.trim().slice(0, 20) : '';

      if (fullName.length < 2 || fullName.length > 80) {
        res.status(400).json({ error: 'Full name must be between 2 and 80 characters.' });
        return;
      }

      const [updated] = await db
        .update(users)
        .set({ fullName, phone, address, city, postalCode })
        .where(eq(users.id, req.authUser!.id))
        .returning();

      res.json({ user: toPublicUser(updated, req.authUser!.authProvider) });
    } catch (error) {
      console.error('Profile update failed:', error);
      res.status(500).json({ error: 'Could not save profile changes.' });
    }
  });

  app.get('/api/cart', requireAuth, async (req: AuthRequest, res) => {
    try {
      const items = await getUserCart(req.authUser!.id);
      res.json({ items });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load cart';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/cart', requireAuth, async (req: AuthRequest, res) => {
    try {
      const productId = Number(req.body?.productId);
      const quantity = Number(req.body?.quantity ?? 1);
      if (!Number.isInteger(productId) || productId <= 0) {
        res.status(400).json({ error: 'Valid productId is required.' });
        return;
      }
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
        res.status(400).json({ error: 'Quantity must be between 1 and 50.' });
        return;
      }
      const items = await upsertCartItem(req.authUser!.id, productId, quantity);
      res.json({ items });
    } catch (error: unknown) {
      if (error instanceof Error && error.message === 'PRODUCT_NOT_FOUND') {
        res.status(404).json({ error: 'Product not found.' });
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to update cart';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/cart/sync', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      for (const entry of rawItems.slice(0, 30)) {
        const productId = Number(entry?.productId);
        const quantity = Number(entry?.quantity);
        if (Number.isInteger(productId) && productId > 0 && Number.isInteger(quantity) && quantity > 0) {
          try {
            await upsertCartItem(req.authUser!.id, productId, Math.min(quantity, 20));
          } catch {
            // Skip invalid products during merge
          }
        }
      }
      const items = await getUserCart(req.authUser!.id);
      res.json({ items });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to sync cart';
      res.status(500).json({ error: message });
    }
  });

  app.put('/api/cart/:productId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const productId = Number(req.params.productId);
      const quantity = Number(req.body?.quantity);
      if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(quantity) || quantity > 50) {
        res.status(400).json({ error: 'Invalid product or quantity.' });
        return;
      }
      const items = await setCartItemQuantity(req.authUser!.id, productId, quantity);
      res.json({ items });
    } catch (error: unknown) {
      if (error instanceof Error && error.message === 'PRODUCT_NOT_FOUND') {
        res.status(404).json({ error: 'Product not found.' });
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to update cart';
      res.status(500).json({ error: message });
    }
  });

  app.delete('/api/cart/:productId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const productId = Number(req.params.productId);
      if (!Number.isInteger(productId) || productId <= 0) {
        res.status(400).json({ error: 'Invalid productId.' });
        return;
      }
      const items = await setCartItemQuantity(req.authUser!.id, productId, 0);
      res.json({ items });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to remove item';
      res.status(500).json({ error: message });
    }
  });

  app.delete('/api/cart', requireAuth, async (req: AuthRequest, res) => {
    try {
      await clearUserCart(req.authUser!.id);
      res.json({ items: [] });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to clear cart';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/orders', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const customerName = typeof req.body?.customerName === 'string' ? req.body.customerName.trim() : '';
      const customerEmail = typeof req.body?.customerEmail === 'string' ? req.body.customerEmail.trim() : '';
      const customerPhone = typeof req.body?.customerPhone === 'string' ? req.body.customerPhone.trim() : '';
      const shippingAddress =
        typeof req.body?.shippingAddress === 'string' ? req.body.shippingAddress.trim() : '';
      const shippingCity = typeof req.body?.shippingCity === 'string' ? req.body.shippingCity.trim() : '';
      const shippingPostalCode =
        typeof req.body?.shippingPostalCode === 'string' ? req.body.shippingPostalCode.trim() : '';
      const paymentMethod =
        req.body?.paymentMethod === 'Cash on Delivery' ? 'Cash on Delivery' : 'Card';

      if (customerName.length < 2) {
        res.status(400).json({ error: 'Please enter the recipient full name.' });
        return;
      }
      if (!isValidEmail(customerEmail)) {
        res.status(400).json({ error: 'Please enter a valid contact email.' });
        return;
      }
      if (customerPhone.length < 6) {
        res.status(400).json({ error: 'Please enter a valid contact phone number.' });
        return;
      }
      if (shippingAddress.length < 5 || shippingCity.length < 2 || shippingPostalCode.length < 3) {
        res.status(400).json({ error: 'Please complete your delivery address, city, and postal code.' });
        return;
      }

      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      const sanitizedItems: { productId: number; quantity: number }[] = [];
      for (const entry of rawItems) {
        const productId = Number(entry?.productId);
        const quantity = Number(entry?.quantity);
        if (Number.isInteger(productId) && productId > 0 && Number.isInteger(quantity) && quantity >= 1 && quantity <= 50) {
          sanitizedItems.push({ productId, quantity });
        }
      }

      if (sanitizedItems.length === 0) {
        res.status(400).json({ error: 'Your shopping bag is empty.' });
        return;
      }

      const order = await createOrderRecord({
        userId: req.authUser?.id ?? null,
        customerName,
        customerEmail,
        customerPhone,
        shippingAddress,
        shippingCity,
        shippingPostalCode,
        paymentMethod,
        items: sanitizedItems,
      });

      res.status(201).json({ order });
    } catch (error: unknown) {
      if (error instanceof Error) {
        if (error.message === 'EMPTY_OR_INVALID_ITEMS' || error.message === 'PRODUCT_NOT_FOUND') {
          res.status(400).json({ error: 'One or more items in your bag are no longer available.' });
          return;
        }
        if (error.message.startsWith('INSUFFICIENT_STOCK:')) {
          const itemName = error.message.slice('INSUFFICIENT_STOCK:'.length);
          res.status(409).json({ error: `Not enough stock remaining for ${itemName}.` });
          return;
        }
      }
      const message = error instanceof Error ? error.message : 'Failed to place order';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/orders/my', requireAuth, async (req: AuthRequest, res) => {
    try {
      const userOrders = await getOrdersForUser(req.authUser!.id);
      res.json({ orders: userOrders });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load orders';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/admin/status', requireAuth, async (req: AuthRequest, res) => {
    try {
      const configuredPasscode = process.env['ADMIN_PASSCODE']?.trim() || '';
      const adminExists = await hasAnyAdmin();
      res.json({
        isAdmin: req.authUser!.role === 'admin',
        hasAdmin: adminExists,
        requiresPasscode: configuredPasscode.length > 0,
        canClaimFirstRun: !adminExists && configuredPasscode.length === 0,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to check admin status';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/admin/claim', requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.authUser!.role === 'admin') {
        res.json({ user: req.authUser });
        return;
      }

      const configuredPasscode = process.env['ADMIN_PASSCODE']?.trim() || '';
      if (configuredPasscode.length > 0) {
        const provided = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
        const a = Buffer.from(provided);
        const b = Buffer.from(configuredPasscode);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          res.status(403).json({ error: 'Invalid administrator passcode.' });
          return;
        }
      } else {
        const adminExists = await hasAnyAdmin();
        if (adminExists && req.authUser!.email.toLowerCase() !== OWNER_ADMIN_EMAIL) {
          res.status(403).json({
            error: 'An administrator account is already claimed for this store.',
          });
          return;
        }
      }

      const [updated] = await db
        .update(users)
        .set({ role: 'admin' })
        .where(eq(users.id, req.authUser!.id))
        .returning();

      res.json({ user: toPublicUser(updated, req.authUser!.authProvider) });
    } catch (error) {
      console.error('Admin claim failed:', error);
      res.status(500).json({ error: 'Could not activate administrator access.' });
    }
  });

  app.get('/api/admin/overview', requireAuth, requireAdmin, async (_req, res) => {
    try {
      const overview = await getAdminOverview();
      res.json({ overview });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load overview';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/admin/orders', requireAuth, requireAdmin, async (_req, res) => {
    try {
      const allOrders = await getAllOrdersAdmin();
      res.json({ orders: allOrders });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load customer orders';
      res.status(500).json({ error: message });
    }
  });

  app.patch('/api/admin/orders/:id/status', requireAuth, requireAdmin, async (req, res) => {
    try {
      const orderId = Number(req.params.id);
      const status = typeof req.body?.status === 'string' ? req.body.status : '';
      if (!Number.isInteger(orderId) || orderId <= 0) {
        res.status(400).json({ error: 'Invalid order ID.' });
        return;
      }
      if (!VALID_ORDER_STATUSES.includes(status as (typeof VALID_ORDER_STATUSES)[number])) {
        res.status(400).json({ error: 'Invalid order status.' });
        return;
      }
      const updated = await updateOrderStatusAdmin(orderId, status);
      if (!updated) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      res.json({ order: updated });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to update order status';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/admin/products', requireAuth, requireAdmin, async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const category = typeof req.body?.category === 'string' ? req.body.category.trim() : '';
      const price = Number(req.body?.price);
      const shortDescription =
        typeof req.body?.shortDescription === 'string' ? req.body.shortDescription.trim() : '';
      const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
      const imageUrl = typeof req.body?.imageUrl === 'string' ? req.body.imageUrl.trim() : '';
      const stock = Number(req.body?.stock ?? 20);
      const rating = Number(req.body?.rating ?? 4.8);
      const featured = Boolean(req.body?.featured);

      if (name.length < 2 || name.length > 120) {
        res.status(400).json({ error: 'Product name must be between 2 and 120 characters.' });
        return;
      }
      if (!VALID_CATEGORIES.includes(category as (typeof VALID_CATEGORIES)[number])) {
        res.status(400).json({ error: 'Please select a valid product category.' });
        return;
      }
      if (!Number.isFinite(price) || price <= 0 || price > 50000) {
        res.status(400).json({ error: 'Price must be a valid amount greater than 0.' });
        return;
      }
      if (shortDescription.length < 5 || description.length < 10) {
        res.status(400).json({ error: 'Please provide both a short summary and full description.' });
        return;
      }
      if (!isSafeImageUrl(imageUrl)) {
        res.status(400).json({
          error: 'Image must be a studio preset, local asset, or valid https:// URL.',
        });
        return;
      }
      if (!Number.isInteger(stock) || stock < 0 || stock > 10000) {
        res.status(400).json({ error: 'Stock must be a whole number between 0 and 10,000.' });
        return;
      }

      const clampedRating = Number.isFinite(rating) ? Math.min(5, Math.max(1, Number(rating.toFixed(1)))) : 4.8;
      const product = await createProductRecord({
        name,
        category,
        priceCents: Math.round(price * 100),
        shortDescription,
        description,
        imageUrl,
        rating: clampedRating,
        stock,
        featured,
        specs: {
          Category: category,
          Availability: stock > 0 ? 'In Stock' : 'Out of Stock',
          Warranty: '2-Year ShopEase Guarantee',
        },
      });

      res.status(201).json({ product });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to create product';
      res.status(500).json({ error: message });
    }
  });

  app.put('/api/admin/products/:id', requireAuth, requireAdmin, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid product ID.' });
        return;
      }

      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const category = typeof req.body?.category === 'string' ? req.body.category.trim() : '';
      const price = Number(req.body?.price);
      const shortDescription =
        typeof req.body?.shortDescription === 'string' ? req.body.shortDescription.trim() : '';
      const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
      const imageUrl = typeof req.body?.imageUrl === 'string' ? req.body.imageUrl.trim() : '';
      const stock = Number(req.body?.stock);
      const rating = Number(req.body?.rating);
      const featured = Boolean(req.body?.featured);

      if (name.length < 2 || name.length > 120) {
        res.status(400).json({ error: 'Product name must be between 2 and 120 characters.' });
        return;
      }
      if (!VALID_CATEGORIES.includes(category as (typeof VALID_CATEGORIES)[number])) {
        res.status(400).json({ error: 'Please select a valid product category.' });
        return;
      }
      if (!Number.isFinite(price) || price <= 0 || price > 50000) {
        res.status(400).json({ error: 'Price must be greater than 0.' });
        return;
      }
      if (shortDescription.length < 5 || description.length < 10) {
        res.status(400).json({ error: 'Please provide both a short summary and full description.' });
        return;
      }
      if (!isSafeImageUrl(imageUrl)) {
        res.status(400).json({
          error: 'Image must be a studio preset, local asset, or valid https:// URL.',
        });
        return;
      }
      if (!Number.isInteger(stock) || stock < 0 || stock > 10000) {
        res.status(400).json({ error: 'Stock must be a whole number between 0 and 10,000.' });
        return;
      }

      const clampedRating = Number.isFinite(rating) ? Math.min(5, Math.max(1, Number(rating.toFixed(1)))) : 4.8;
      const updated = await updateProductRecord(id, {
        name,
        category,
        priceCents: Math.round(price * 100),
        shortDescription,
        description,
        imageUrl,
        stock,
        rating: clampedRating,
        featured,
      });

      if (!updated) {
        res.status(404).json({ error: 'Product not found.' });
        return;
      }
      res.json({ product: updated });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to update product';
      res.status(500).json({ error: message });
    }
  });

  app.delete('/api/admin/products/:id', requireAuth, requireAdmin, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid product ID.' });
        return;
      }
      const deleted = await deleteProductRecord(id);
      if (!deleted) {
        res.status(404).json({ error: 'Product not found.' });
        return;
      }
      res.json({ deletedId: id });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to delete product';
      res.status(500).json({ error: message });
    }
  });

  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ShopEase server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
