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
  price INTEGER CHECK (price > 0),
  category TEXT NOT NULL CHECK (category IN ('Gift sets', 'Food & treats', 'Toys', 'Home', 'Wellness')),
  emoji TEXT NOT NULL DEFAULT '🎁',
  description TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS products_category_created_idx
  ON products (category, created_at DESC);

ALTER TABLE products ALTER COLUMN price DROP NOT NULL;

CREATE TABLE IF NOT EXISTS gifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  giver_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (giver_user_id <> recipient_user_id),
  UNIQUE (product_id, giver_user_id, recipient_user_id)
);

CREATE INDEX IF NOT EXISTS gifts_giver_created_idx
  ON gifts (giver_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS gifts_recipient_created_idx
  ON gifts (recipient_user_id, created_at DESC);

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
