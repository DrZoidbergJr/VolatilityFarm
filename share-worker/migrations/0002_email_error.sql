-- Why the desk email failed (Resend's status and message), for email_status = 'failed'.
ALTER TABLE requests ADD COLUMN email_error TEXT;
