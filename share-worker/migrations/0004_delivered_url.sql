-- Link to what was delivered for a request (set in the /ukis back office).
ALTER TABLE requests ADD COLUMN delivered_url TEXT;
