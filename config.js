// ========== KONFIGURASI BOT ==========

// 1. Identitas Bot & Owner
const TELEGRAM_BOT_TOKEN = '8478245221:AAEkR8AmhIxa7AJD0mDfAGccqCJBb_UrfGY'; 
const OWNER_ID = 8496196553;
const USERNAME_OWNER = '@YukaaOfficial'; 

// 2. Syarat Join (Channel & Group)
// Support multiple groups/channels: pisahkan dengan koma, mis. '@group1,@group2'
const VERIFICATION_GROUP_USERNAME = '@ROOMYUKA,@ROOMYUKA2';  // contoh 2 group
const VERIFICATION_CHANNEL_USERNAME = '@SOMEONEYUK4,@SOMEONEYUK42'; // contoh 2 channel

// 3. Konfigurasi API Email (Vercel)
const API_URL = 'https://botfixred.vercel.app/api/send-email';
const API_KEY = 'beckk001';
const COOLDOWN_DURATION = 300000; 
const COOLDOWN_TIME = 1000 * 1000; 
const MAX_RECONNECT_ATTEMPTS = 10;
const FIX_COOLDOWN = 15 * 60 * 1000; // 15 menit

// 4. Sistem Referral & Backup
const REFERRAL_COUNT_NEEDED = 2; 
const REFERRAL_BONUS_FIX = 5;    
const BACKUP_INTERVAL_HOURS = 3;         
const BACKUP_COOLDOWN_START_HOURS = 1;   

// 5. Nama File Media 
const START_IMAGE_FILE = 'YukaaOfficial1.jpg';
const START_AUDIO_FILE = 'yukaaCooll.mp3';
const SECONDARY_IMAGE_FILE = 'YukaaOfficial.jpg'; // Tambah .jpg

// 6. Nama File Database (JSON)
const MT_FILE = 'mt_texts.json';          
const PREMIUM_FILE = 'premium_users.json'; 
const USER_DB = 'users.json';             
const HISTORY_DB = 'history.json';        
const SETTINGS_DB = 'settings.json';      
const REFERRAL_DB = 'referral.json';      
const GMAIL_DB = 'gmail_accounts.json';   

// 7. Konfigurasi dari CEKBIO.JS (DIBUTUHKAN OLEH index.js)
const RANDOM_NAMES = [
  "Ahmad", "Budi", "Caca", "Dedi", "Eka", "Fajar", "Gita", "Hadi", "Indra", "Joko",
  "Kiki", "Lina", "Maman", "Nina", "Oki", "Putri", "Rudi", "Sari", "Toni", "Wati"
];

const APPEAL_MESSAGES = [
  "Dear WhatsApp Support, my name is (NAME) and my number is +NUMBER. My account was mistakenly banned. I use WhatsApp for important family communication. Please review and restore my account.",
  "Hi WhatsApp Team, I'm (NAME) with number +NUMBER. My WhatsApp was banned unexpectedly. I need it for my small business to contact customers. Please help me recover my account.",
  "To WhatsApp Support, my account +NUMBER under name (NAME) was banned. I believe this was an error as I only use WhatsApp for personal chats. Kindly investigate and unban my account.",
  "Respected WhatsApp, my number +NUMBER (name: (NAME)) got banned. I use it for school group discussions and contacting teachers. Please restore my access as soon as possible."
];

const WHATSAPP_EMAIL = "support@whatsapp.com";
const EMAIL_SENDER = "your-email@gmail.com";
const EMAIL_PASSWORD = "your-app-password";
const ALLOWED_FILE = "allowed.json";
const ADMIN_FILE = "admin.json";

// Cooldown untuk command cek (sesuaikan dengan kebutuhan)
const CEKBIO_COOLDOWN = 360 * 1000; // 360 detik
const FILE_COOLDOWN = 1000 * 1000; // 1000 detik

export {
  // 1. Telegram Core
  TELEGRAM_BOT_TOKEN, 
  OWNER_ID, 
  USERNAME_OWNER, 
  
  // 2. Verifikasi Channel/Group
  VERIFICATION_GROUP_USERNAME, 
  VERIFICATION_CHANNEL_USERNAME,
  
  // 3. API Vercel
  API_URL, 
  API_KEY,
  COOLDOWN_DURATION, COOLDOWN_TIME, MAX_RECONNECT_ATTEMPTS, FIX_COOLDOWN,

  // 4. Database Files
  MT_FILE, 
  PREMIUM_FILE, 
  USER_DB, 
  HISTORY_DB, 
  SETTINGS_DB, 
  REFERRAL_DB, 
  GMAIL_DB,
  
  // 5. Config Referral & Backup
  REFERRAL_COUNT_NEEDED, 
  REFERRAL_BONUS_FIX, 
  BACKUP_INTERVAL_HOURS, 
  BACKUP_COOLDOWN_START_HOURS,
  
  // 6. Media Assets
  START_IMAGE_FILE, 
  START_AUDIO_FILE, 
  SECONDARY_IMAGE_FILE,
  
  // 7. Konfigurasi CEKBIO (DIBUTUHKAN)
  RANDOM_NAMES,
  APPEAL_MESSAGES,
  WHATSAPP_EMAIL,
  EMAIL_SENDER,
  EMAIL_PASSWORD,
  ALLOWED_FILE,
  ADMIN_FILE,
  CEKBIO_COOLDOWN,
  FILE_COOLDOWN
};