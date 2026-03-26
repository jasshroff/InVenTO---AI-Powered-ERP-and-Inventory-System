-- InVenTO Database Schema
-- Jewellery Store Management System for Shree Gopaldas Vallabhdas Jewellers

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================
-- USERS / STAFF TABLE
-- ============================================================
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    employee_id VARCHAR(20) UNIQUE NOT NULL,
    full_name VARCHAR(100) NOT NULL,
    email VARCHAR(100) UNIQUE NOT NULL,
    phone VARCHAR(15),
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'manager', 'salesperson')),
    avatar_url VARCHAR(500),
    is_active BOOLEAN DEFAULT true,
    last_login TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- CUSTOMERS TABLE
-- ============================================================
CREATE TABLE customers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    customer_code VARCHAR(20) UNIQUE NOT NULL,
    full_name VARCHAR(100) NOT NULL,
    phone VARCHAR(15) NOT NULL,
    email VARCHAR(100),
    address TEXT,
    city VARCHAR(50),
    state VARCHAR(50) DEFAULT 'Gujarat',
    pincode VARCHAR(10),
    gst_number VARCHAR(20),
    pan_number VARCHAR(15),
    aadhar_number VARCHAR(15),
    date_of_birth DATE,
    anniversary DATE,
    loyalty_points INTEGER DEFAULT 0,
    total_purchases DECIMAL(15,2) DEFAULT 0,
    notes TEXT,
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- INVENTORY TABLE
-- ============================================================
CREATE TABLE inventory (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    item_code VARCHAR(30) UNIQUE NOT NULL,
    barcode VARCHAR(50),
    category VARCHAR(50) NOT NULL CHECK (category IN ('gold', 'silver', 'diamond', 'platinum', 'gemstone', 'other')),
    sub_category VARCHAR(50) NOT NULL, -- ring, necklace, bangle, earring, pendant, chain, etc.
    item_name VARCHAR(150) NOT NULL,
    description TEXT,
    huid VARCHAR(20), -- Hallmark Unique Identification Number
    purity VARCHAR(10) NOT NULL, -- 24K, 22K, 18K, 999, 925 etc.
    gross_weight DECIMAL(10,3) NOT NULL, -- in grams
    net_weight DECIMAL(10,3) NOT NULL, -- in grams
    stone_weight DECIMAL(10,3) DEFAULT 0,
    stone_value DECIMAL(12,2) DEFAULT 0,
    making_charge_type VARCHAR(20) DEFAULT 'per_gram' CHECK (making_charge_type IN ('per_gram', 'fixed', 'percentage')),
    making_charge DECIMAL(12,2) DEFAULT 0,
    metal_rate DECIMAL(12,2) NOT NULL, -- rate per gram at time of entry
    cost_price DECIMAL(15,2) NOT NULL,
    selling_price DECIMAL(15,2),
    quantity INTEGER DEFAULT 1,
    min_stock_level INTEGER DEFAULT 1,
    location VARCHAR(50), -- shelf/rack location
    supplier VARCHAR(100),
    supplier_invoice VARCHAR(50),
    image_url VARCHAR(500),
    tag_printed BOOLEAN DEFAULT false,
    is_sold BOOLEAN DEFAULT false,
    is_active BOOLEAN DEFAULT true,
    added_by UUID REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- INVOICES TABLE
-- ============================================================
CREATE TABLE invoices (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    invoice_number VARCHAR(30) UNIQUE NOT NULL,
    invoice_date DATE NOT NULL DEFAULT CURRENT_DATE,
    customer_id UUID REFERENCES customers(id),
    billing_type VARCHAR(20) NOT NULL CHECK (billing_type IN ('gold', 'silver', 'mixed')),
    
    -- Gold totals
    gold_total_weight DECIMAL(10,3) DEFAULT 0,
    gold_metal_value DECIMAL(15,2) DEFAULT 0,
    gold_making_charges DECIMAL(15,2) DEFAULT 0,
    gold_stone_value DECIMAL(15,2) DEFAULT 0,
    gold_subtotal DECIMAL(15,2) DEFAULT 0,
    
    -- Silver totals
    silver_total_weight DECIMAL(10,3) DEFAULT 0,
    silver_metal_value DECIMAL(15,2) DEFAULT 0,
    silver_making_charges DECIMAL(15,2) DEFAULT 0,
    silver_stone_value DECIMAL(15,2) DEFAULT 0,
    silver_subtotal DECIMAL(15,2) DEFAULT 0,
    
    -- Tax
    subtotal DECIMAL(15,2) NOT NULL DEFAULT 0,
    cgst_rate DECIMAL(5,2) DEFAULT 1.50,
    cgst_amount DECIMAL(15,2) DEFAULT 0,
    sgst_rate DECIMAL(5,2) DEFAULT 1.50,
    sgst_amount DECIMAL(15,2) DEFAULT 0,
    total_tax DECIMAL(15,2) DEFAULT 0,
    
    -- Final
    discount DECIMAL(15,2) DEFAULT 0,
    round_off DECIMAL(5,2) DEFAULT 0,
    grand_total DECIMAL(15,2) NOT NULL DEFAULT 0,
    amount_paid DECIMAL(15,2) DEFAULT 0,
    balance_due DECIMAL(15,2) DEFAULT 0,
    payment_mode VARCHAR(30) DEFAULT 'cash' CHECK (payment_mode IN ('cash', 'card', 'upi', 'bank_transfer', 'cheque', 'mixed')),
    payment_status VARCHAR(20) DEFAULT 'paid' CHECK (payment_status IN ('paid', 'partial', 'unpaid')),
    
    notes TEXT,
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- INVOICE ITEMS TABLE
-- ============================================================
CREATE TABLE invoice_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    inventory_id UUID REFERENCES inventory(id),
    item_name VARCHAR(150) NOT NULL,
    category VARCHAR(50) NOT NULL,
    huid VARCHAR(20),
    purity VARCHAR(10),
    gross_weight DECIMAL(10,3) NOT NULL,
    net_weight DECIMAL(10,3) NOT NULL,
    stone_weight DECIMAL(10,3) DEFAULT 0,
    stone_value DECIMAL(12,2) DEFAULT 0,
    metal_rate DECIMAL(12,2) NOT NULL,
    metal_value DECIMAL(15,2) NOT NULL,
    making_charge DECIMAL(12,2) DEFAULT 0,
    item_total DECIMAL(15,2) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- TAGS TABLE
-- ============================================================
CREATE TABLE tags (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    inventory_id UUID NOT NULL REFERENCES inventory(id),
    tag_number VARCHAR(30) UNIQUE NOT NULL,
    item_code VARCHAR(30) NOT NULL,
    item_name VARCHAR(150) NOT NULL,
    category VARCHAR(50) NOT NULL,
    purity VARCHAR(10) NOT NULL,
    gross_weight DECIMAL(10,3) NOT NULL,
    net_weight DECIMAL(10,3) NOT NULL,
    huid VARCHAR(20),
    metal_rate DECIMAL(12,2),
    making_charge DECIMAL(12,2),
    selling_price DECIMAL(15,2),
    printed BOOLEAN DEFAULT false,
    printed_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- STOCK ALERTS TABLE
-- ============================================================
CREATE TABLE stock_alerts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    inventory_id UUID REFERENCES inventory(id),
    item_code VARCHAR(30) NOT NULL,
    item_name VARCHAR(150) NOT NULL,
    category VARCHAR(50) NOT NULL,
    current_stock INTEGER NOT NULL,
    min_stock_level INTEGER NOT NULL,
    alert_type VARCHAR(20) DEFAULT 'low_stock' CHECK (alert_type IN ('low_stock', 'out_of_stock', 'expiring')),
    is_resolved BOOLEAN DEFAULT false,
    resolved_at TIMESTAMP,
    resolved_by UUID REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- ACTIVITY LOG TABLE
-- ============================================================
CREATE TABLE activity_log (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id),
    user_name VARCHAR(100),
    action VARCHAR(50) NOT NULL, -- 'inventory_add', 'invoice_create', 'customer_add', etc.
    entity_type VARCHAR(30) NOT NULL, -- 'inventory', 'invoice', 'customer', 'user'
    entity_id UUID,
    description TEXT,
    metadata JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- INDEXES
-- ============================================================
CREATE INDEX idx_inventory_category ON inventory(category);
CREATE INDEX idx_inventory_item_code ON inventory(item_code);
CREATE INDEX idx_inventory_huid ON inventory(huid);
CREATE INDEX idx_inventory_is_sold ON inventory(is_sold);
CREATE INDEX idx_customers_phone ON customers(phone);
CREATE INDEX idx_customers_code ON customers(customer_code);
CREATE INDEX idx_invoices_number ON invoices(invoice_number);
CREATE INDEX idx_invoices_date ON invoices(invoice_date);
CREATE INDEX idx_invoices_customer ON invoices(customer_id);
CREATE INDEX idx_invoice_items_invoice ON invoice_items(invoice_id);
CREATE INDEX idx_tags_inventory ON tags(inventory_id);
CREATE INDEX idx_activity_log_user ON activity_log(user_id);
CREATE INDEX idx_activity_log_action ON activity_log(action);
CREATE INDEX idx_activity_log_created ON activity_log(created_at);

-- ============================================================
-- SEED DATA
-- ============================================================
INSERT INTO users (employee_id, full_name, email, phone, password_hash, role) VALUES
('EMP001', 'Admin User', 'admin@invento.com', '9876543210', '$2a$10$xVqYLGEKQW5PZKMs5vG/2eRhKnFdHt3ERSxWVHJGY6l2xDqNSIqyy', 'admin'),
('EMP002', 'Rajesh Manager', 'rajesh@invento.com', '9876543211', '$2a$10$xVqYLGEKQW5PZKMs5vG/2eRhKnFdHt3ERSxWVHJGY6l2xDqNSIqyy', 'manager'),
('EMP003', 'Priya Sales', 'priya@invento.com', '9876543212', '$2a$10$xVqYLGEKQW5PZKMs5vG/2eRhKnFdHt3ERSxWVHJGY6l2xDqNSIqyy', 'salesperson');
-- Default password for all: "password123"
