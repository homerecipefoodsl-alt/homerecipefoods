-- Home Recipe Foods (HRF) Cloudflare D1 Query Indexes
-- Migration: 0002_indexes.sql
-- Focused indexes aligned to actual storefront, admin, AI, recruitment, and auth query patterns.

CREATE INDEX IF NOT EXISTS idx_products_category_slug ON products(category_slug);
CREATE INDEX IF NOT EXISTS idx_products_status_visible ON products(status, visible, deleted);
CREATE INDEX IF NOT EXISTS idx_products_featured_popular ON products(featured, popular, display_order);
CREATE INDEX IF NOT EXISTS idx_products_display_order ON products(display_order);
CREATE INDEX IF NOT EXISTS idx_products_name_en ON products(name_en);
CREATE INDEX IF NOT EXISTS idx_products_name_bn ON products(name_bn);

CREATE INDEX IF NOT EXISTS idx_categories_visible_order ON categories(visible, active, deleted, display_order);

CREATE INDEX IF NOT EXISTS idx_outlets_visible_order ON outlets(visible, active, deleted, display_order);

CREATE INDEX IF NOT EXISTS idx_hero_banners_active_order ON hero_banners(active, visible, display_order);

CREATE INDEX IF NOT EXISTS idx_homepage_sections_order ON homepage_sections(display_order);

CREATE INDEX IF NOT EXISTS idx_admins_email_active ON admins(email, active, status);
CREATE INDEX IF NOT EXISTS idx_admins_username ON admins(username);
CREATE INDEX IF NOT EXISTS idx_admins_role_active ON admins(role, active);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_uid_exp ON admin_sessions(uid, expires_at);

CREATE INDEX IF NOT EXISTS idx_activity_logs_ts_module ON activity_logs(timestamp DESC, module);

CREATE INDEX IF NOT EXISTS idx_job_postings_status_deadline ON job_postings(status, deleted, deadline);
CREATE INDEX IF NOT EXISTS idx_job_applications_job_status ON job_applications(job_id, status, deleted, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_complaints_status_created ON complaints(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_complaints_ref_code ON complaints(reference_code);

CREATE INDEX IF NOT EXISTS idx_chat_sessions_updated ON chat_sessions(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created ON chat_messages(session_id, created_at ASC);
