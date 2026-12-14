# ShopEase — Full-Stack E-Commerce Web Application

ShopEase is a complete full-stack e-commerce platform built with React, TypeScript, Tailwind CSS, Express.js, and SQL (Cloud SQL PostgreSQL via Drizzle ORM in the live AI Studio runtime, with a complete MySQL 8.0+ SQL script included at `database/shopease_mysql.sql`).

## Project Structure

- `server.ts` — Express.js REST APIs (Products, Auth, Cart, Checkout/Orders, Admin Dashboard) + Vite dev/prod server
- `src/db/schema.ts` — Relational SQL schema (`users`, `products`, `cart_items`, `orders`, `order_items`)
- `src/db/repository.ts` — Parameterized database queries, lazy catalog seeding, and transactional checkout
- `src/middleware/auth.ts` — Firebase Auth + email/password (`scrypt`) verification and admin role guard
- `src/App.tsx` & `src/components/` — Storefront, Product Catalog, Product Details, Shopping Cart Drawer, Checkout & Confirmation, User Account/Profile, and Admin Dashboard
- `database/shopease_mysql.sql` — Complete MySQL DDL and seed script for local MySQL Workbench / CLI import

## Running the Project in VS Code

1. **Prerequisites**
   - Install **Node.js 20+** and **VS Code**.
   - Install **PostgreSQL 15+** (for running the Drizzle ORM server as-is) or **MySQL 8.0+** (if importing `database/shopease_mysql.sql` directly).

2. **Open & Install Dependencies**
   - Open the project folder in VS Code (`File → Open Folder`).
   - Open the integrated terminal (`Ctrl + \``) and run:
     ```bash
     npm install
     ```

3. **Configure Environment Variables**
   - Copy `.env.example` to `.env` and fill in your local SQL credentials:
     ```env
     SQL_HOST=localhost
     SQL_USER=your_db_user
     SQL_PASSWORD=your_db_password
     SQL_DB_NAME=shopease_db
     SQL_ADMIN_USER=your_db_user
     SQL_ADMIN_PASSWORD=your_db_password
     ADMIN_PASSCODE=choose-a-strong-passcode
     ```

4. **Create Database Tables**
   - With PostgreSQL + Drizzle ORM:
     ```bash
     npx drizzle-kit push --config=src/db/drizzle.config.ts
     ```
   - Or, to load the MySQL script in MySQL Workbench / CLI:
     ```bash
     mysql -u root -p < database/shopease_mysql.sql
     ```

5. **Start the Development Server**
   ```bash
   npm run dev
   ```
   Open **http://localhost:3000** in your browser. The 12 sample products are seeded automatically on the first catalog request.

6. **Production Build**
   ```bash
   npm run build
   NODE_ENV=production npm start
   ```
