# InVenTO: AI-Powered Inventory & ERP System

**InVenTO** is a comprehensive Enterprise Resource Planning (ERP) system built with Next.js, Tailwind CSS, and MongoDB. It provides robust tools for inventory management, sales tracking, purchases, customer relationship management (CRM), and intelligent analytics powered by Gemini AI.

## 🚀 Key Features

- **🛍️ POS Billing**: Fast, real-time point-of-sale interface for generating invoices.
- **📦 Inventory Management**:
  - Add, edit, and delete products.
  - Track stock levels with real-time updates.
  - Product categorization and search.
- **📊 Financial Reports**:
  - Daily, monthly, and yearly sales reports.
  - Profit and loss (P&L) analysis.
  - Expense tracking.
- **👥 Customer & Supplier Management**:
  - Maintain customer and supplier databases.
  - Track outstanding balances.
- **🔮 AI Insights**:
  - Use Gemini AI to generate business insights and analysis on your data.
- **🔐 Authentication**:
  - Secure login system with role-based access (Admin/Staff).

## 🛠️ Tech Stack

- **Frontend**: Next.js 14 (App Router), React 18
- **Styling**: Tailwind CSS, Lucide Icons
- **Database**: MongoDB (Local/Atlas)
- **Backend**: Node.js, Express, TypeScript, Mongoose
- **AI Integration**: Google Gemini API
- **Authentication**: JSON Web Tokens (JWT)

## 📋 Prerequisites

- **Node.js**: >= 20.x
- **MongoDB**: Local installation or MongoDB Atlas account

## 🐳 Run with Docker (recommended)

The only prerequisite is [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```bash
cp .env.example .env              # optional: set JWT_SECRET etc.
docker compose up -d --build      # build and start MongoDB, API, AI service, frontend
docker compose exec backend node scripts/seedAdmin.js   # first run only: create admin user
```

| Service  | URL                          |
|----------|------------------------------|
| App      | http://localhost:5173        |
| API      | http://localhost:5001/api    |
| AI       | http://localhost:8000        |
| MongoDB  | mongodb://localhost:27017    |

Log in with `admin@invento.com` / `admin123`. Stop with `docker compose down` (add `-v` to also wipe the database).

## 🏃‍♂️ Quick Start

Follow these steps to get the project running on your local machine.

### 1. Backend Setup

```bash
# Navigate to backend directory
cd backend

# Install dependencies
npm install

# Create a .env file with your MongoDB URL
cp .env.example .env

# Edit .env with your MongoDB connection string
# VITE_API_URL=http://localhost:5001
# MONGODB_URI=mongodb+srv://your_user:[EMAIL_ADDRESS]/invento?appName=Cluster0

# Run the server
npm run dev
```

The backend server will start on `http://localhost:5001`.

### 2. Frontend Setup

```bash
# Navigate to frontend directory
cd frontend

# Install dependencies
npm install

# Run the development server
npm run dev
```

The frontend will be available at `http://localhost:5173`.

### 3. Login Credentials

Use these credentials to log in:

- **Email**: `[EMAIL_ADDRESS]`
- **Password**: `password`

## 📂 Project Structure

```
InVenTO---
├── backend/          # Node.js/Express API Server
│   ├── src/          # Source code (Controllers, Models, Routes)
│   ├── middleware/   # Authentication middleware
│   └── .env          # Environment variables
└── frontend/         # Next.js Application
    ├── src/app/      # Pages (Dashboard, POS, Products, etc.)
    ├── src/components/ # Reusable UI components
    ├── src/lib/        # API services and utilities
    └── .env          # Environment variables
```

## 🔧 Configuration

Ensure your MongoDB URI is correctly set in both `.env` files:

**Backend** (`backend/.env`):
```env
MONGODB_URI=your_mongodb_connection_string
PORT=5001
```

**Frontend** (`frontend/.env`):
```env
VITE_API_URL=http://localhost:5001
VITE_GEMINI_API_KEY=your_gemini_api_key
```

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/AmazingFeature`)
3. Commit your changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

## 📄 License

This project is licensed under the MIT License.
