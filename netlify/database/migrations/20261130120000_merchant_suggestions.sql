-- Shop categories other people chose to share (name and category only), waiting for the owner's review.
-- Approved ones are served to every copy of the app, so a shop classified once is known to everyone.
CREATE TABLE merchant_suggestions (
  norm TEXT NOT NULL,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  votes INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  first_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (norm, category)
);
CREATE INDEX merchant_suggestions_status_idx ON merchant_suggestions (status);
