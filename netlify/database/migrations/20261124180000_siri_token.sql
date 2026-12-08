-- Token for Siri / Apple Intelligence shortcuts: read a budget summary, propose budget limits,
-- and add transactions read by the on-device model. Cannot change keys or delete data.
ALTER TABLE owner ADD COLUMN siri_hash TEXT;
