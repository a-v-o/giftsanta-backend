CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique
  ON users (lower(email));

ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_email TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS users_pending_email_lower_unique
  ON users (lower(pending_email))
  WHERE pending_email IS NOT NULL;

CREATE TABLE IF NOT EXISTS email_verification_codes (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('signup', 'email_change')),
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempt_count SMALLINT NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 5),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS email_verification_codes_email_idx
  ON email_verification_codes (lower(email));

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seed_key TEXT UNIQUE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  price INTEGER NOT NULL CHECK (price > 0),
  category TEXT NOT NULL CHECK (category IN ('Gift sets', 'Food & treats', 'Toys', 'Home', 'Wellness')),
  emoji TEXT NOT NULL DEFAULT '🎁',
  description TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS products_category_created_idx
  ON products (category, created_at DESC);

CREATE TABLE IF NOT EXISTS merchant_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  business_name TEXT NOT NULL CHECK (char_length(business_name) BETWEEN 1 AND 120),
  paystack_subaccount_code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS merchant_id UUID REFERENCES merchant_accounts(id) ON DELETE CASCADE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0);

CREATE INDEX IF NOT EXISTS products_merchant_created_idx
  ON products (merchant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS gift_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_user_id UUID NOT NULL REFERENCES users(id),
  merchant_id UUID NOT NULL REFERENCES merchant_accounts(id),
  product_id UUID NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price INTEGER NOT NULL CHECK (unit_price > 0),
  total_amount_kobo INTEGER NOT NULL CHECK (total_amount_kobo > 0),
  platform_fee_kobo INTEGER NOT NULL CHECK (platform_fee_kobo >= 0),
  recipient_name TEXT NOT NULL CHECK (char_length(recipient_name) BETWEEN 1 AND 80),
  recipient_email TEXT NOT NULL,
  delivery_address TEXT NOT NULL CHECK (char_length(delivery_address) BETWEEN 10 AND 500),
  delivery_note TEXT NOT NULL DEFAULT '' CHECK (char_length(delivery_note) <= 500),
  payment_reference TEXT NOT NULL UNIQUE,
  payment_url TEXT,
  status TEXT NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment', 'paid', 'processing', 'shipped', 'delivered', 'expired', 'failed', 'refund_required')),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '30 minutes',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS gift_orders_buyer_created_idx
  ON gift_orders (buyer_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS gift_orders_merchant_created_idx
  ON gift_orders (merchant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS wishlist_items (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS exchanges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  budget INTEGER NOT NULL CHECK (budget > 0),
  exchange_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'matched')),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS exchanges_created_by_created_idx
  ON exchanges (created_by, created_at DESC);

CREATE TABLE IF NOT EXISTS exchange_members (
  exchange_id UUID NOT NULL REFERENCES exchanges(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 80),
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (exchange_id, user_id)
);

CREATE TABLE IF NOT EXISTS exchange_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exchange_id UUID NOT NULL REFERENCES exchanges(id) ON DELETE CASCADE,
  invitee_name TEXT NOT NULL CHECK (char_length(invitee_name) BETWEEN 1 AND 80),
  invitee_email TEXT NOT NULL,
  accepted_by UUID REFERENCES users(id) ON DELETE CASCADE,
  accepted_at TIMESTAMPTZ,
  email_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (exchange_id, invitee_email),
  CHECK ((accepted_by IS NULL) = (accepted_at IS NULL))
);

ALTER TABLE exchange_invitations ADD COLUMN IF NOT EXISTS email_sent_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS exchange_invitations_email_idx
  ON exchange_invitations (lower(invitee_email), exchange_id);

CREATE TABLE IF NOT EXISTS exchange_assignments (
  exchange_id UUID NOT NULL REFERENCES exchanges(id) ON DELETE CASCADE,
  giver_user_id UUID NOT NULL,
  recipient_user_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (exchange_id, giver_user_id),
  UNIQUE (exchange_id, recipient_user_id),
  CHECK (giver_user_id <> recipient_user_id),
  FOREIGN KEY (exchange_id, giver_user_id)
    REFERENCES exchange_members(exchange_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (exchange_id, recipient_user_id)
    REFERENCES exchange_members(exchange_id, user_id) ON DELETE CASCADE
);
