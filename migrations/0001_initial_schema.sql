-- Home Recipe Foods (HRF) Cloudflare D1 Initial Schema
-- Migration: 0001_initial_schema.sql
-- Non-destructive & idempotent (IF NOT EXISTS only; zero DROP TABLE or DELETE statements).
-- Stores structured metadata and Cloudflare R2 object keys/URLs only (never binary files or Base64 blobs).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_en TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  icon TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  image_key TEXT DEFAULT '',
  description TEXT DEFAULT '',
  description_en TEXT DEFAULT '',
  display_order INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT DEFAULT '',
  seo_title TEXT DEFAULT '',
  seo_description TEXT DEFAULT '',
  extra_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS occasions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_en TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  icon TEXT DEFAULT '',
  description TEXT DEFAULT '',
  description_en TEXT DEFAULT '',
  display_order INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT DEFAULT '',
  seo_title TEXT DEFAULT '',
  seo_description TEXT DEFAULT '',
  extra_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_bn TEXT DEFAULT '',
  name_en TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  category_id TEXT DEFAULT '',
  category_slug TEXT NOT NULL,
  category_name TEXT DEFAULT '',
  category_name_en TEXT DEFAULT '',
  product_type TEXT DEFAULT '',
  price REAL NOT NULL DEFAULT 0,
  old_price REAL DEFAULT NULL,
  discount TEXT DEFAULT '',
  price_label TEXT DEFAULT '',
  price_unit TEXT DEFAULT '',
  unit TEXT DEFAULT '',
  short_description TEXT DEFAULT '',
  short_description_en TEXT DEFAULT '',
  description TEXT DEFAULT '',
  description_en TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  image_key TEXT DEFAULT '',
  image_alt TEXT DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]',
  ingredients_json TEXT NOT NULL DEFAULT '[]',
  sizes_json TEXT NOT NULL DEFAULT '[]',
  weight TEXT DEFAULT '',
  occasions_json TEXT NOT NULL DEFAULT '[]',
  showrooms_json TEXT NOT NULL DEFAULT '[]',
  availability TEXT NOT NULL DEFAULT 'In Showroom',
  important_notes TEXT DEFAULT '',
  featured INTEGER NOT NULL DEFAULT 0,
  popular INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0,
  display_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'published',
  master_key TEXT DEFAULT '',
  rating REAL DEFAULT NULL,
  stock INTEGER DEFAULT NULL,
  sku TEXT DEFAULT '',
  extra_json TEXT DEFAULT '{}',
  created_by TEXT DEFAULT '',
  updated_by TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outlets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_en TEXT DEFAULT '',
  area TEXT NOT NULL DEFAULT '',
  area_en TEXT DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  address_en TEXT DEFAULT '',
  description TEXT DEFAULT '',
  description_en TEXT DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  alternate_phone TEXT DEFAULT '',
  email TEXT DEFAULT '',
  opening_hours TEXT NOT NULL DEFAULT '',
  opening_hours_en TEXT DEFAULT '',
  opening_time TEXT DEFAULT '',
  closing_time TEXT DEFAULT '',
  weekly_holiday TEXT DEFAULT '',
  region TEXT DEFAULT '',
  order_line_en TEXT DEFAULT '',
  order_line_bn TEXT DEFAULT '',
  map_url TEXT DEFAULT '',
  lat REAL DEFAULT 0,
  lng REAL DEFAULT 0,
  image_url TEXT DEFAULT '',
  image_key TEXT DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]',
  available_categories_json TEXT NOT NULL DEFAULT '[]',
  available_products_json TEXT NOT NULL DEFAULT '[]',
  is_main INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  visible INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0,
  display_order INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT DEFAULT '',
  seo_title TEXT DEFAULT '',
  seo_description TEXT DEFAULT '',
  extra_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hero_banners (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  subtitle TEXT DEFAULT '',
  title_bn TEXT DEFAULT '',
  subtitle_bn TEXT DEFAULT '',
  cta_label TEXT DEFAULT '',
  cta_link TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  image_key TEXT DEFAULT '',
  mobile_image_url TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  visible INTEGER NOT NULL DEFAULT 1,
  overlay_opacity REAL DEFAULT 0.45,
  display_order INTEGER NOT NULL DEFAULT 0,
  start_date TEXT DEFAULT '',
  end_date TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'published',
  extra_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS homepage_sections (
  id TEXT PRIMARY KEY,
  section_key TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  visible INTEGER NOT NULL DEFAULT 1,
  display_order INTEGER NOT NULL DEFAULT 0,
  title_bn TEXT DEFAULT '',
  title_en TEXT DEFAULT '',
  subtitle_bn TEXT DEFAULT '',
  subtitle_en TEXT DEFAULT '',
  content_bn TEXT DEFAULT '',
  content_en TEXT DEFAULT '',
  cta_text_bn TEXT DEFAULT '',
  cta_text_en TEXT DEFAULT '',
  cta_link TEXT DEFAULT '',
  background_image TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'published',
  extra_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS greetings (
  id TEXT PRIMARY KEY,
  use_dynamic_date INTEGER NOT NULL DEFAULT 1,
  custom_date_text TEXT DEFAULT '',
  custom_date_text_en TEXT DEFAULT '',
  greeting_text TEXT DEFAULT '',
  greeting_text_en TEXT DEFAULT '',
  daily_message TEXT DEFAULT '',
  daily_message_en TEXT DEFAULT '',
  special_message TEXT DEFAULT '',
  special_message_en TEXT DEFAULT '',
  announcement TEXT DEFAULT '',
  announcement_en TEXT DEFAULT '',
  extra_json TEXT DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_settings (
  id TEXT PRIMARY KEY,
  brand_name TEXT NOT NULL DEFAULT 'Home Recipe Foods',
  tagline TEXT DEFAULT '',
  support_online INTEGER NOT NULL DEFAULT 1,
  support_phone TEXT DEFAULT '',
  brand_email TEXT DEFAULT '',
  messenger_url TEXT DEFAULT '',
  facebook_url TEXT DEFAULT '',
  instagram_url TEXT DEFAULT '',
  youtube_url TEXT DEFAULT '',
  whatsapp_url TEXT DEFAULT '',
  hero_slides_json TEXT NOT NULL DEFAULT '[]',
  settings_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS seo_settings (
  id TEXT PRIMARY KEY,
  site_title TEXT DEFAULT '',
  site_title_bn TEXT DEFAULT '',
  meta_description TEXT DEFAULT '',
  meta_keywords TEXT DEFAULT '',
  og_title TEXT DEFAULT '',
  og_description TEXT DEFAULT '',
  og_image TEXT DEFAULT '',
  twitter_card TEXT DEFAULT 'summary_large_image',
  homepage_title TEXT DEFAULT '',
  homepage_description TEXT DEFAULT '',
  extra_json TEXT DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_knowledge (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  question_bn TEXT DEFAULT '',
  question_en TEXT DEFAULT '',
  answer_bn TEXT DEFAULT '',
  answer_en TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  visible INTEGER NOT NULL DEFAULT 1,
  display_order INTEGER NOT NULL DEFAULT 0,
  extra_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  folder TEXT NOT NULL DEFAULT 'General',
  url TEXT NOT NULL,
  storage_path TEXT DEFAULT '',
  mime_type TEXT DEFAULT 'image/jpeg',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  uploaded_by_email TEXT DEFAULT '',
  uploaded_by TEXT DEFAULT '',
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- =====================================================================
-- Identity, Authorization, Sessions & Audit Tables
-- =====================================================================

CREATE TABLE IF NOT EXISTS admins (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  username TEXT DEFAULT '',
  name TEXT DEFAULT '',
  display_name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  manager_id TEXT DEFAULT '',
  manager_title TEXT DEFAULT '',
  role TEXT NOT NULL,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  password_hash TEXT DEFAULT '',
  password_salt TEXT DEFAULT '',
  password_iterations INTEGER NOT NULL DEFAULT 100000,
  reset_token_hash TEXT DEFAULT '',
  reset_token_expires_at TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS rbac_roles (
  email TEXT PRIMARY KEY,
  uid TEXT DEFAULT '',
  username TEXT DEFAULT '',
  name TEXT DEFAULT '',
  display_name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  manager_id TEXT DEFAULT '',
  manager_title TEXT DEFAULT '',
  role TEXT NOT NULL,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  added_by_email TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS admin_usernames (
  username TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT DEFAULT '',
  display_name TEXT NOT NULL,
  photo_url TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  manager_id TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'customer',
  permissions_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id TEXT PRIMARY KEY,
  admin_uid TEXT NOT NULL,
  admin_email TEXT NOT NULL,
  action TEXT NOT NULL,
  module TEXT NOT NULL,
  record_id TEXT NOT NULL,
  details_json TEXT DEFAULT '{}',
  timestamp TEXT NOT NULL
);

-- =====================================================================
-- Recruitment, Complaints & Live Support Tables
-- =====================================================================

CREATE TABLE IF NOT EXISTS job_postings (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  title_en TEXT DEFAULT '',
  department TEXT DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  vacancies INTEGER NOT NULL DEFAULT 1,
  salary TEXT NOT NULL DEFAULT '',
  salary_type TEXT DEFAULT '',
  workplace TEXT NOT NULL DEFAULT '',
  employment_type TEXT NOT NULL DEFAULT '',
  working_hours TEXT DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  responsibilities_json TEXT NOT NULL DEFAULT '[]',
  requirements_json TEXT NOT NULL DEFAULT '[]',
  education_requirement TEXT DEFAULT '',
  experience_requirement TEXT DEFAULT '',
  benefits_json TEXT NOT NULL DEFAULT '[]',
  start_date TEXT NOT NULL DEFAULT '',
  deadline TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Draft',
  contact_info TEXT DEFAULT '',
  instructions TEXT DEFAULT '',
  deleted INTEGER NOT NULL DEFAULT 0,
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_applications (
  id TEXT PRIMARY KEY,
  application_code TEXT NOT NULL UNIQUE,
  job_id TEXT NOT NULL,
  job_slug TEXT NOT NULL,
  job_title TEXT NOT NULL,
  job_category TEXT NOT NULL,
  full_name TEXT NOT NULL,
  mobile TEXT NOT NULL,
  email TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Submitted',
  shortlisted INTEGER NOT NULL DEFAULT 0,
  photo_url TEXT DEFAULT '',
  photo_storage_path TEXT DEFAULT '',
  admin_notes TEXT DEFAULT '',
  reviewed_by TEXT DEFAULT '',
  reviewed_at TEXT DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  submitted_date_text TEXT DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_application_locks (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_application_counters (
  id TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_exams (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  job_id TEXT NOT NULL,
  job_title TEXT NOT NULL,
  exam_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  duration TEXT NOT NULL,
  location TEXT NOT NULL,
  exam_type TEXT NOT NULL,
  instructions TEXT DEFAULT '',
  total_marks INTEGER NOT NULL DEFAULT 100,
  pass_marks INTEGER NOT NULL DEFAULT 40,
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_application_statuses (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  job_title TEXT NOT NULL,
  job_category TEXT NOT NULL,
  mobile_hash TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Submitted',
  submitted_date_text TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS complaints (
  id TEXT PRIMARY KEY,
  reference_code TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT DEFAULT '',
  category TEXT NOT NULL,
  showroom_id TEXT NOT NULL,
  showroom_name TEXT NOT NULL,
  message TEXT NOT NULL,
  attachment_image TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'New',
  priority TEXT DEFAULT 'Normal',
  admin_note TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  assigned_admin_email TEXT DEFAULT '',
  assigned_admin_name TEXT DEFAULT '',
  last_message TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  sender_role TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS migration_reconciliation (
  id TEXT PRIMARY KEY,
  collection_name TEXT NOT NULL,
  source_project TEXT NOT NULL,
  source_count INTEGER NOT NULL DEFAULT 0,
  dest_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  notes TEXT DEFAULT '',
  verified_at TEXT NOT NULL
);
