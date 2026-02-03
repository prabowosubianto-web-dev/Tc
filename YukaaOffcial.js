import { Telegraf, Markup } from 'telegraf';
import fs from 'fs';
import nodemailer from 'nodemailer';
import archiver from 'archiver';
import cron from 'node-cron';
import { fileURLToPath } from 'url';
import path from 'path';
import axios from 'axios';
import { PassThrough } from 'stream';
import csv from 'csv-parser';
import XLSX from 'xlsx';
import qrcode from 'qrcode';
import P from 'pino';
import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from "@whiskeysockets/baileys";

// Import konfigurasi dari config.js (VERSI BERSIH)
import {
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
  GMAIL_DB, // Database Gmail Penting
  
  // 5. Config Referral & Backup
  REFERRAL_COUNT_NEEDED, 
  REFERRAL_BONUS_FIX, 
  BACKUP_INTERVAL_HOURS, 
  BACKUP_COOLDOWN_START_HOURS,
  
  // 6. Media Assets
  START_IMAGE_FILE, 
  START_AUDIO_FILE, 
  SECONDARY_IMAGE_FILE 
} from './config.js';

// ========== KONSTANTA TAMBAHAN DARI CEKBIO.JS ==========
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

const GROUP_LINK = "https://t.me/your_group";
const VERIFICATION_GROUP_ID = -1001234567890;
const WHATSAPP_EMAIL = "support@whatsapp.com";
const EMAIL_SENDER = "your-email@gmail.com";
const EMAIL_PASSWORD = "your-app-password";
const ALLOWED_FILE = "allowed.json";
const ADMIN_FILE = "admin.json";

// Cooldown untuk command cek (sesuaikan dengan kebutuhan)
const CEKBIO_COOLDOWN = 360 * 1000; // 360 detik
const FILE_COOLDOWN = 1000 * 1000; // 1000 detik

// Inisialisasi bot Telegram
const bot = new Telegraf(TELEGRAM_BOT_TOKEN);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// PATH & DATA GLOBAL
const DATABASE_DIR = path.join(__dirname, 'database');
const REF_FILE_PATH = path.join(DATABASE_DIR, REFERRAL_DB);
const ROLES_FILE_PATH = path.join(DATABASE_DIR, "roles.json");
const USER_DB_PATH = path.join(DATABASE_DIR, USER_DB);
const LAST_BACKUP_FILE = path.join(DATABASE_DIR, "last_backup.txt");
const GMAIL_DB_PATH = path.join(DATABASE_DIR, GMAIL_DB);
const ALLOWED_FILE_PATH = path.join(DATABASE_DIR, ALLOWED_FILE);
const ADMIN_FILE_PATH = path.join(DATABASE_DIR, ADMIN_FILE);

// GLOBAL VARIABLES
let roleData = { owners: [], premiums: [] };
let lastBackupTimestamp = 0;
let allowedIds = [];
let adminIds = [];
let whatsappSock = null;
let isWhatsAppConnected = false;
let reconnectAttempts = 0;
let qrCodeString = '';

const DB_FILES = [
  MT_FILE, PREMIUM_FILE, USER_DB, HISTORY_DB, 
  SETTINGS_DB, 'roles.json', REFERRAL_DB, GMAIL_DB,
  ALLOWED_FILE, ADMIN_FILE
];
const userCooldowns = new Map();

function getWIBTime() {
  return new Date().toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  }).replace(/\./g, ':');
}

// --- Fungsi Sleep (Jeda agar tidak kena Flood Limit Telegram) ---
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// ===================== FUNGSI UTILITAS DASAR =====================

// Baca database
function readDb(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATABASE_DIR, file), 'utf8'));
  } catch (e) {
    return (file === REFERRAL_DB || file === USER_DB) ? {} : []; 
  }
}

// Tulis database
function writeDb(file, data) {
  fs.writeFileSync(path.join(DATABASE_DIR, file), JSON.stringify(data, null, 4), 'utf8');
}

// Inisialisasi file database
function initDbFile(filePath, defaultData) {
  if (!fs.existsSync(path.join(DATABASE_DIR, filePath))) {
    fs.writeFileSync(path.join(DATABASE_DIR, filePath), JSON.stringify(defaultData, null, 4), 'utf8');
  }
}

// Inisialisasi semua file database
function initAllDb() {
  initDbFile(MT_FILE, []);
  initDbFile(PREMIUM_FILE, []);
  initDbFile(USER_DB, {});
  initDbFile(HISTORY_DB, []);
  initDbFile('owners.json', [OWNER_ID]);
  initDbFile('emails.json', []);
  initDbFile(SETTINGS_DB, {
    global_cooldown: 0,
    active_mt_id: 0,
    active_email_id: 0
  });
  initDbFile('roles.json', { owners: [], premiums: [] });
  initDbFile(REFERRAL_DB, {}); 
  initDbFile(GMAIL_DB, []);
  initDbFile(ALLOWED_FILE, []);
  initDbFile(ADMIN_FILE, []);
}

// Helper functions (Access)
function isOwner(userId) {
  return userId.toString() === OWNER_ID.toString();
}

function isAdmin(userId) {
  const uid = userId.toString();
  if (isOwner(userId)) return true;
  
  // Cek Owner Tambahan
  const isAddOwner = roleData.owners.some(o => o.id === uid && !isExpired(o.expireAt));
  if (isAddOwner) return true;

  // Cek Premium (Jika ingin premium juga bisa akses admin command)
  const isPrem = roleData.premiums.some(p => p.id === uid && !isExpired(p.expireAt));
  return isPrem;
}

function isAllowed(userId) {
  return isAdmin(userId) || isPremium(userId) || allowedIds.includes(userId.toString());
}

function isExpired(expireAt) {
    if (!expireAt) return true;
    if (expireAt === "permanent") return false;
    return Date.now() > expireAt;
}

function isPremium(id) {
    const uid = id.toString();
    if (isOwner(uid)) return true;
    
    const prem = roleData.premiums.find(p => p.id.toString() === uid);
    if (!prem) return false;
    return !isExpired(prem.expireAt);
}

// Dapatkan Uptime
const getUptime = () => {
    const uptimeSeconds = process.uptime();
    const hours = Math.floor(uptimeSeconds / 3600);
    const minutes = Math.floor((uptimeSeconds % 3600) / 60);
    const seconds = Math.floor(uptimeSeconds % 60);
    return `${hours}h ${minutes}m ${seconds}s`;
};

// Parsing Durasi Role
function parseDuration(dur) {
    if (!dur) return null;
    const unit = dur.slice(-1).toLowerCase();
    const num = parseInt(dur);
    const now = Date.now();

    switch (unit) {
        case "d": return now + num * 24 * 60 * 60 * 1000;
        case "w": return now + num * 7 * 24 * 60 * 60 * 1000;
        case "m": return now + num * 30 * 24 * 60 * 60 * 1000;
        case "p": return "permanent";
        default: return null;
    }
}

function formatDurationText(expireAt) {
    if (expireAt === "permanent") return "Permanen";
    const sisa = expireAt - Date.now();
    const hari = Math.max(1, Math.ceil(sisa / (24 * 60 * 60 * 1000)));
    return `${hari} hari`;
}

// ========== FUNGSI UTILITAS LANJUTAN ==========

// Helper function untuk kirim error ke Owner
async function sendOwnerError(ctx, error, context = 'Global Error') {
  const time = typeof getWIBTime === 'function' ? getWIBTime() : new Date().toLocaleString();

  const errorMessage = 
    `<blockquote><b>𝚂𝚈𝚂𝚃𝙴𝙼 𝙲𝚁𝙸𝚃𝙸𝙲𝙰𝙻 𝙰𝙻𝙴𝚁𝚃</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `𝚄𝚂𝙴𝚁: @${ctx.from?.username || 'N/A'}\n` +
    `𝚄𝚂𝙴𝚁 𝙸𝙳: <code>${ctx.from?.id || 'N/A'}</code>\n` +
    `𝙲𝙷𝙰𝚃 𝙸𝙳: <code>${ctx.chat?.id || 'N/A'}</code>\n\n` +
    `𝙲𝙾𝙽𝚃𝙴𝚇𝚃: ${context}\n` +
    `𝙴𝚁𝚁𝙾𝚁: <code>${error.message}</code>\n\n` +
    `𝚃𝙸𝙼𝙴: ${time}</blockquote>`;

  try {
    await bot.telegram.sendMessage(OWNER_ID, errorMessage, { parse_mode: 'HTML' });
  } catch (e) {
    console.error('Gagal kirim error ke owner:', e);
  }
}

// Load roles
function loadRoles() {
    if (fs.existsSync(ROLES_FILE_PATH)) {
        try {
            roleData = JSON.parse(fs.readFileSync(ROLES_FILE_PATH));
            if (!Array.isArray(roleData.owners)) roleData.owners = [];
            if (!Array.isArray(roleData.premiums)) roleData.premiums = [];
        } catch (err) {
            console.error("⚠️ Gagal baca roles.json, reset data:", err.message);
            roleData = { owners: [], premiums: [] };
        }
    } else {
        roleData = { owners: [], premiums: [] };
    }
    saveRoles();
}

function saveRoles() {
    fs.writeFileSync(ROLES_FILE_PATH, JSON.stringify(roleData, null, 2));
}

// Load data allowed dan admin
function loadData() {
  try {
    const rawAllowed = fs.readFileSync(ALLOWED_FILE_PATH, 'utf8');
    allowedIds = JSON.parse(rawAllowed);
  } catch (e) { 
    allowedIds = [];
    console.log('❌ allowed.json tidak ada, mulai dengan list empty');
  }

  try {
    const rawAdmin = fs.readFileSync(ADMIN_FILE_PATH, 'utf8');
    adminIds = JSON.parse(rawAdmin);
  } catch (e) { 
    adminIds = [];
    console.log('❌ admin.json tidak ada, mulai dengan list empty');
  }
}

// Helper functions (Save)
function saveAllowed() {
  try {
    fs.writeFileSync(ALLOWED_FILE_PATH, JSON.stringify(allowedIds, null, 2), 'utf8');
  } catch (e) {
    console.error('❌ Gagal simpan allowed.json', e);
  }
}

function saveAdmin() {
  try {
    fs.writeFileSync(ADMIN_FILE_PATH, JSON.stringify(adminIds, null, 2), 'utf8');
  } catch (e) {
    console.error('❌ Gagal simpan admin.json', e);
  }
}

// Bangun inline keyboard untuk verifikasi (JOIN channel/group + VERIFY)
function buildVerificationKeyboard() {
  const buttons = [];

  // Channels (bisa banyak, dipisah koma)
  const channels = (VERIFICATION_CHANNEL_USERNAME || '').toString().split(',').map(s => s.replace(/@/g, '').trim()).filter(Boolean);
  channels.forEach(ch => {
    buttons.push([{ text: `𝐽𝑂𝐼𝑁 𝐶𝐻𝐴𝐍𝐍𝐄𝐿 — ${ch}`, url: `https://t.me/${ch}` }]);
  });

  // Groups (bisa banyak, dipisah koma)
  const groups = (VERIFICATION_GROUP_USERNAME || '').toString().split(',').map(s => s.replace(/@/g, '').trim()).filter(Boolean);
  groups.forEach(g => {
    buttons.push([{ text: `𝐽𝑂𝐼𝑁 𝐺𝑅𝐎𝐔𝑃 — ${g}`, url: `https://t.me/${g}` }]);
  });

  // Tambah tombol verify di bawah
  buttons.push([{ text: '𝑉𝐸𝑅𝐼𝐹𝑌', callback_data: 'verify_now' }]);

  return Markup.inlineKeyboard(buttons);
}

// Dapatkan user data
function getUser(userId) {
  const users = readDb(USER_DB);
  const defaultUser = {
    id: userId,
    username: 'N/A',
    status: isOwner(userId) ? 'owner' : 'free',
    is_banned: 0,
    last_fix: 0,
    fix_limit: 10,
    referral_points: 0,
    referred_by: null,
  };
  return users[userId] ? { ...defaultUser, ...users[userId] } : defaultUser;
}

// Fungsi baru untuk memastikan user ada di database USER_DB
function createUserIfNotExist(userId, username) {
    const users = readDb(USER_DB);
    const userIdStr = userId.toString();
    
    if (!users[userIdStr]) {
        const defaultUser = {
            id: userIdStr,
            username: username || 'N/A',
            status: isOwner(userId) ? 'owner' : 'free',
            is_banned: 0,
            last_fix: 0,
            fix_limit: 0,
            referral_points: 0,
            referred_by: null,
            join_date: new Date().toISOString(),
        };
        users[userIdStr] = defaultUser;
        writeDb(USER_DB, users);
        console.log(`✅ New user registered in USER_DB: ${userIdStr}`);
        return true;
    }
    if (users[userIdStr].username !== username) {
        users[userIdStr].username = username || 'N/A';
        writeDb(USER_DB, users);
    }
    return false;
}

// Simpan user data
function saveUser(user) {
  const users = readDb(USER_DB);
  users[user.id] = user;
  writeDb(USER_DB, users);
}

// Simpan history
function saveHistory(data) {
  const history = readDb(HISTORY_DB);
  const historyArray = Array.isArray(history) ? history : []; 
  const newId = historyArray.length > 0 ? historyArray[historyArray.length - 1].id + 1 : 1;
  
  historyArray.push({ id: newId, ...data, timestamp: getWIBTime() });
  writeDb(HISTORY_DB, historyArray);
}

// Load Referral
function loadRefs() {
    if (!fs.existsSync(REF_FILE_PATH)) {
        fs.writeFileSync(REF_FILE_PATH, JSON.stringify({}));
        return {};
    }
    try {
        return JSON.parse(fs.readFileSync(REF_FILE_PATH, 'utf8'));
    } catch (e) {
        return {};
    }
}

function saveRefs(data) {
    fs.writeFileSync(REF_FILE_PATH, JSON.stringify(data, null, 2));
}

// Helper functions for Gmail Accounts
function getGmailAccounts() {
  if (!fs.existsSync(GMAIL_DB_PATH)) return [];
  try {
    return JSON.parse(fs.readFileSync(GMAIL_DB_PATH, 'utf8'));
  } catch (e) {
    return [];
  }
}

function saveGmailAccounts(data) {
  fs.writeFileSync(GMAIL_DB_PATH, JSON.stringify(data, null, 4), 'utf8');
}

// Fungsi untuk mendapatkan sender berikutnya secara round-robin
function getNextSender() {
  const accounts = getGmailAccounts();
  if (accounts.length === 0) return null;
  
  const settings = readDb(SETTINGS_DB);
  let activeId = settings.active_email_id || 0;
  
  const currentIds = accounts.map(acc => acc.id);
  let currentIndex = currentIds.indexOf(activeId);

  if (currentIndex === -1 || currentIndex >= accounts.length - 1) {
    currentIndex = 0;
  } else {
    currentIndex += 1;
  }
  
  const nextSender = accounts[currentIndex];
  settings.active_email_id = nextSender.id;
  writeDb(SETTINGS_DB, settings);
  
  return nextSender;
}

// ========== FUNGSI DARI CEKBIO.JS ==========

// Cooldown system
function checkCooldown(userId, commandType = 'fix') {
  if (isAdmin(userId)) return { allowed: true, remaining: 0 };
  
  const cooldownTime = commandType === 'cekbio' ? CEKBIO_COOLDOWN : 
                      commandType === 'file' ? FILE_COOLDOWN : FIX_COOLDOWN;
  
  const now = Date.now();
  const lastUsed = userCooldowns.get(userId);
  
  if (lastUsed) {
    const timePassed = now - lastUsed;
    if (timePassed < cooldownTime) {
      const remaining = Math.ceil((cooldownTime - timePassed) / 1000);
      return { allowed: false, remaining };
    }
  }
  
  userCooldowns.set(userId, now);
  return { allowed: true, remaining: 0 };
}

function getRandomName() {
  return RANDOM_NAMES[Math.floor(Math.random() * RANDOM_NAMES.length)];
}

function getRandomAppealMessage(name, number) {
  const randomIndex = Math.floor(Math.random() * APPEAL_MESSAGES.length);
  return APPEAL_MESSAGES[randomIndex]
    .replace('(NAME)', name)
    .replace('+NUMBER', number);
}

// Helper untuk cek nomor repe (nomor bagus)
function isRepeNumber(number) {
  const numStr = number.toString();
  if (/(\d)\1{2,}/.test(numStr)) return true;
  
  const digits = numStr.split('').map(Number);
  let sequentialUp = true;
  let sequentialDown = true;
  
  for (let i = 1; i < digits.length; i++) {
    if (digits[i] !== digits[i-1] + 1) sequentialUp = false;
    if (digits[i] !== digits[i-1] - 1) sequentialDown = false;
  }
  
  if (sequentialUp || sequentialDown) return true;
  if (numStr === numStr.split('').reverse().join('')) return true;
  
  if (numStr.length % 2 === 0) {
    const half = numStr.length / 2;
    if (numStr.slice(0, half) === numStr.slice(half)) return true;
  }
  
  return false;
}

function getVerificationPercentage(number) {
  const numStr = number.toString();
  if (isRepeNumber(number)) return 99;
  if (/(\d)\1{3,}/.test(numStr)) return 95;
  if (/(\d)\1{2,}/.test(numStr)) return 90;
  
  const digits = numStr.split('').map(Number);
  let sequentialUp = true;
  let sequentialDown = true;
  
  for (let i = 1; i < digits.length; i++) {
    if (digits[i] !== digits[i-1] + 1) sequentialUp = false;
    if (digits[i] !== digits[i-1] - 1) sequentialDown = false;
  }
  
  if (sequentialUp || sequentialDown) return 85;
  
  if (numStr.length >= 6) {
    if (numStr.length % 2 === 0) {
      const half = numStr.length / 2;
      if (numStr.slice(0, half) === numStr.slice(half)) return 80;
    }
    if (/(\d)\1(\d)\2(\d)\3/.test(numStr)) return 75;
  }
  
  if (numStr.length >= 12) return 70;
  if (numStr.length >= 10) return 60;
  if (numStr.length >= 8) return 50;
  
  return 40;
}

// Fungsi untuk menghitung persentase "tidak ngejam"
function getJamPercentage(bio, setAt, metaBusiness) {
  let basePercentage = 50;
  
  if (bio && bio.length > 0) {
    if (bio.length > 100) basePercentage -= 20;
    else if (bio.length > 50) basePercentage -= 15;
    else if (bio.length > 20) basePercentage -= 10;
    else basePercentage -= 5;
  } else {
    basePercentage += 15;
  }
  
  if (setAt) {
    const now = new Date();
    const bioDate = new Date(setAt);
    const diffTime = Math.abs(now - bioDate);
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    
    if (diffDays < 30) basePercentage -= 20;
    else if (diffDays < 90) basePercentage -= 10;
    else if (diffDays > 365) basePercentage += 15;
    else if (diffDays > 730) basePercentage += 25;
  } else {
    basePercentage += 10;
  }
  
  if (metaBusiness) {
    basePercentage -= 25;
  }
  
  basePercentage = Math.max(10, Math.min(90, basePercentage));
  return Math.round(basePercentage / 10) * 10;
}

// Fungsi untuk membuat progress bar
function createProgressBar(current, total, length = 20) {
  const percentage = current / total;
  const filledLength = Math.round(length * percentage);
  const emptyLength = length - filledLength;
  
  const filledBar = '█'.repeat(filledLength);
  const emptyBar = '░'.repeat(emptyLength);
  
  return `[${filledBar}${emptyBar}]`;
}

// Fungsi untuk mengecek apakah nomor terdaftar Meta Business
async function checkMetaBusiness(jid) {
  try {
    const businessProfile = await whatsappSock.getBusinessProfile(jid);
    if (businessProfile) {
      return {
        isBusiness: true,
        businessData: businessProfile
      };
    }
    return { isBusiness: false, businessData: null };
  } catch (error) {
    return { isBusiness: false, businessData: null };
  }
}

// Fungsi untuk membuat file TXT hasil cek bio
function createBioResultFile(results, totalNumbers, sourceType = 'Input Manual') {
  const timestamp = Date.now();
  const filename = `Nih hasil nya${timestamp}.txt`;
  
  let fileContent = `HASIL CEK BIO DAN CEK META SEMUA USER DIBAWAH BOS ! SCRIPT BY @luv_llaa\n\n`;
  
  const withBio = results.filter(r => r.registered && r.bio && r.bio.length > 0);
  const withoutBio = results.filter(r => r.registered && (!r.bio || r.bio.length === 0));
  const notRegistered = results.filter(r => !r.registered);
  
  fileContent += `✅ Total Nomor Yang gua cek : ${totalNumbers}\n`;
  fileContent += `📳 Ada bio        : ${withBio.length}\n`;
  fileContent += `📵 Gada Bio        : ${withoutBio.length}\n`;
  fileContent += `🚫 Nomor ampas  : ${notRegistered.length}\n`;
  fileContent += `📁 Sumber Data      : ${sourceType}\n\n`;
  fileContent += '----------------------------------------\n\n';
  
  if (withBio.length > 0) {
    fileContent += `✅ NOMOR YANG ADA BIO NYA (${withBio.length})\n\n`;
    
    const groupedByYear = {};
    withBio.forEach(result => {
      if (result.setAt) {
        const year = new Date(result.setAt).getFullYear();
        if (!groupedByYear[year]) {
          groupedByYear[year] = [];
        }
        groupedByYear[year].push(result);
      } else {
        if (!groupedByYear['Tidak Diketahui']) {
          groupedByYear['Tidak Diketahui'] = [];
        }
        groupedByYear['Tidak Diketahui'].push(result);
      }
    });
    
    const sortedYears = Object.keys(groupedByYear).sort((a, b) => {
      if (a === 'Tidak Diketahui') return 1;
      if (b === 'Tidak Diketahui') return -1;
      return parseInt(a) - parseInt(b);
    });
    
    sortedYears.forEach(year => {
      fileContent += `Tahun ${year}\n\n`;
      
      groupedByYear[year].forEach((result, index) => {
        fileContent += `└─ 📅 ${result.number}\n`;
        fileContent += `   └─ 📝 "${result.bio}"\n`;
        
        if (result.setAt) {
          const date = new Date(result.setAt);
          const dateStr = date.toLocaleDateString('id-ID', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric'
          });
          const timeStr = date.toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
          });
          fileContent += `      └─ ⏰ ${dateStr}, ${timeStr}\n`;
        }
        
        if (result.metaBusiness) {
          fileContent += `      └─ ✅ Nomor Terdaftar Vermet\n`;
        } else {
          fileContent += `      └─ ❌ Nomor Ga Terdaftar Vermet\n`;
        }
        
        const jamPercentage = result.jamPercentage || getJamPercentage(result.bio, result.setAt, result.metaBusiness);
        fileContent += `      └─ Untuk Nomor Ini 📮 ${jamPercentage}% Tidak Ngejam\n`;
        
        fileContent += '\n';
      });
    });
    
    fileContent += '----------------------------------------\n\n';
  }
  
  if (withoutBio.length > 0) {
    fileContent += `📵 NOMOR TANPA BIO / PRIVASI (${withoutBio.length})\n\n`;
    
    withoutBio.forEach((result, index) => {
      fileContent += `${result.number}\n`;
      
      if (result.metaBusiness) {
        fileContent += `└─ ✅ Nomor Ini Terdaftar Meta Business\n`;
      } else {
        fileContent += `└─ ❌ Nomor Ini Tidak Ada Meta Businesses\n`;
      }
      
      const jamPercentage = result.jamPercentage || getJamPercentage(result.bio, result.setAt, result.metaBusiness);
      fileContent += `└─ Untuk Nomor Ini 📮 ${jamPercentage}% Tidak Ngejam\n`;
      
      fileContent += '\n';
    });
    
    fileContent += '\n----------------------------------------\n\n';
  }
  
  if (notRegistered.length > 0) {
    fileContent += `🚫 NOMOR TIDAK TERDAFTAR (${notRegistered.length})\n\n`;
    
    notRegistered.forEach((result, index) => {
      fileContent += `${result.number}\n`;
    });
  }
  
  fs.writeFileSync(filename, fileContent, 'utf8');
  return filename;
}

// Fungsi untuk membuat file TXT hasil cek nokos repe
function createRepeResultFile(registeredRepe, notRegisteredRepe, notRepeNumbers) {
  const timestamp = Date.now();
  const filename = `repe_result_${timestamp}.txt`;
  
  let fileContent = `📚 Hasil cek repe\n\n`;
  
  if (registeredRepe.length > 0) {
    fileContent += `Nokos Repe yang terdaftar\n`;
    registeredRepe.forEach((item, index) => {
      fileContent += `✅ ${index + 1}. ${item.number}\n`;
    });
    fileContent += '\n';
  }
  
  if (notRegisteredRepe.length > 0) {
    fileContent += `Nokos Repe yang tidak terdaftar\n`;
    notRegisteredRepe.forEach((number, index) => {
      fileContent += `❌ ${index + 1}. ${number}\n`;
    });
    fileContent += '\n';
  }

  if (notRepeNumbers.registered.length > 0) {
    fileContent += `Nomor biasa yang terdaftar\n`;
    notRepeNumbers.registered.forEach((number, index) => {
      fileContent += `📱 ${index + 1}. ${number}\n`;
    });
    fileContent += '\n';
  }

  if (notRepeNumbers.notRegistered.length > 0) {
    fileContent += `Nomor biasa yang tidak terdaftar\n`;
    notRepeNumbers.notRegistered.forEach((number, index) => {
      fileContent += `🚫 ${index + 1}. ${number}\n`;
    });
  }
  
  fs.writeFileSync(filename, fileContent, 'utf8');
  return filename;
}

// ========== KONEKSI WHATSAPP DENGAN QR CODE & PAIRING ==========

// Koneksi WhatsApp dengan QR Code
async function startWhatsApp() {
  try {
    if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      console.log('❌ Gagal reconnect WhatsApp setelah beberapa percobaan. Silakan restart bot.');
      return;
    }

    reconnectAttempts++;
    
    if (reconnectAttempts > 1) {
      console.log(`🔄 Mencoba reconnect WhatsApp... (Percobaan ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`);
    }
    
    console.log('🔄 Menghubungkan ke WhatsApp...');
    const { state, saveCreds } = await useMultiFileAuthState("auth");
    const { version } = await fetchLatestBaileysVersion();

    whatsappSock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: true,
      logger: P({ level: "silent" }),
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 10000,
      browser: ["Ubuntu", "Chrome", "20.0.04"],
      generateHighQualityLinkPreview: true,
    });

    whatsappSock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;
      
      if (qr) {
        qrCodeString = qr;
        console.log('📱 QR Code diterima, tunggu perintah /getqr untuk mengirim...');
      }

      if (connection === "close") {
        const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
        console.log("❌ Koneksi WhatsApp terputus:", lastDisconnect?.error);
        
        if (shouldReconnect) {
          console.log("🔄 WhatsApp terputus, menghubungkan ulang...");
          isWhatsAppConnected = false;
          setTimeout(() => startWhatsApp(), 5000);
        } else {
          console.log("❌ WhatsApp logged out, perlu scan QR code baru.");
          isWhatsAppConnected = false;
          if (fs.existsSync("./auth")) {
            fs.rmSync("./auth", { recursive: true });
          }
          setTimeout(() => startWhatsApp(), 3000);
        }
      } else if (connection === "open") {
        isWhatsAppConnected = true;
        reconnectAttempts = 0;
        qrCodeString = '';
        console.log(`✅ WhatsApp terhubung sebagai ${whatsappSock.user.id}`);
        
        try {
          await bot.telegram.sendMessage(OWNER_ID, 
            `<blockquote>✅ *WhatsApp Berhasil Terhubung!*\n\n` +
            `📱 *User ID:* ${whatsappSock.user.id}\n` +
            `👤 *Nama:* ${whatsappSock.user.name || 'Tidak ada nama'}\n` +
            `🔗 *Status:* Connected\n\n` +
            `Bot siap digunakan!</blockquote>`,
            { parse_mode: 'HTML' }
          );
        } catch (error) {
          console.error('Gagal kirim notifikasi ke owner:', error);
        }
      }
    });

    whatsappSock.ev.on("creds.update", saveCreds);

    whatsappSock.ev.on('messages.upsert', async (m) => {
      if (m.type === 'notify') {
        for (const msg of m.messages) {
          console.log('Pesan masuk dari WhatsApp:', msg.key.remoteJid);
        }
      }
    });

  } catch (error) {
    console.error('❌ Error saat menghubungkan WhatsApp:', error);
    setTimeout(() => startWhatsApp(), 10000);
  }
}

// ========== FUNGSI UNTUK MEMBACA BERBAGAI JENIS FILE ==========

// Fungsi untuk membaca file TXT
async function readTxtFile(fileBuffer) {
  const content = fileBuffer.toString('utf8');
  return content.split(/[\r\n]+/).filter(num => num.trim().length > 0);
}

// Fungsi untuk membaca file CSV
async function readCsvFile(fileBuffer) {
  return new Promise((resolve, reject) => {
    const numbers = [];
    const bufferStream = new PassThrough();
    bufferStream.end(fileBuffer);
    
    bufferStream
      .pipe(csv())
      .on('data', (row) => {
        Object.values(row).forEach(value => {
          if (value && value.toString().trim().length > 0) {
            numbers.push(value.toString().trim());
          }
        });
      })
      .on('end', () => {
        resolve(numbers);
      })
      .on('error', (error) => {
        reject(error);
      });
  });
}

// Fungsi untuk membaca file XLSX
async function readXlsxFile(fileBuffer) {
  const workbook = XLSX.read(fileBuffer, { type: 'buffer' });
  const numbers = [];
  
  workbook.SheetNames.forEach(sheetName => {
    const worksheet = workbook.Sheets[sheetName];
    const data = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
    
    data.flat().forEach(value => {
      if (value && value.toString().trim().length > 0) {
        numbers.push(value.toString().trim());
      }
    });
  });
  
  return numbers;
}

// Fungsi untuk memproses file berdasarkan tipe
async function processFile(fileBuffer, fileName) {
  const fileExtension = fileName.toLowerCase().split('.').pop();
  
  switch (fileExtension) {
    case 'txt':
      return await readTxtFile(fileBuffer);
    case 'csv':
      return await readCsvFile(fileBuffer);
    case 'xlsx':
      return await readXlsxFile(fileBuffer);
    default:
      throw new Error(`Format file ${fileExtension} tidak didukung. Gunakan file TXT, CSV, atau XLSX.`);
  }
}

// Fungsi untuk mendapatkan source file type
function getFileSourceType(fileName) {
  const ext = fileName.toLowerCase().split('.').pop();
  switch (ext) {
    case 'txt': return 'File TXT';
    case 'csv': return 'File CSV';
    case 'xlsx': return 'File XLSX';
    default: return 'File';
  }
}

// Fungsi untuk download file dari Telegram
async function downloadTelegramFile(fileId, fileName) {
  try {
    const fileLink = await bot.telegram.getFileLink(fileId);
    const response = await axios({
      method: 'GET',
      url: fileLink.href,
      responseType: 'arraybuffer'
    });
    
    return Buffer.from(response.data);
  } catch (error) {
    console.error('Error downloading file:', error);
    throw new Error(`Gagal mengunduh file: ${error.message}`);
  }
}

// ========== COMMAND WHATSAPP MANAGEMENT ==========

// Command untuk mendapatkan QR Code WhatsApp
bot.command('getqr', async (ctx) => {
  const userId = ctx.message.from.id;
  
  if (!isOwner(userId)) {
    return ctx.reply('<blockquote>🚫 LU SIAPA ? OWNER BUKAN ? SOK SOK AN KONTOL.</blockquote>', { parse_mode: 'HTML' });
  }

  if (isWhatsAppConnected) {
    return ctx.reply('<blockquote>✅ WhatsApp sudah terhubung. Tidak perlu QR Code.</blockquote>', { parse_mode: 'HTML' });
  }

  if (!qrCodeString) {
    return ctx.reply('<blockquote>❌ QR Code belum tersedia. Tunggu beberapa saat atau restart bot.</blockquote>', { parse_mode: 'HTML' });
  }

  try {
    const qrImage = await qrcode.toBuffer(qrCodeString, {
      width: 300,
      margin: 2,
      color: {
        dark: '#000000',
        light: '#FFFFFF'
      }
    });
    
    await ctx.replyWithPhoto({ source: qrImage }, {
      caption: `<blockquote>📱 *SCAN QR CODE INI UNTUK MENGHUBUNGKAN WHATSAPP*\n\n` +
               `1. Buka WhatsApp di ponsel Anda\n` +
               `2. Ketuk menu ⋯ > Perangkat tertaut > Tautkan Perangkat\n` +
               `3. Arahkan kamera ke QR code ini\n\n` +
               `QR Code akan berubah setiap 30 detik</blockquote>`,
      parse_mode: 'HTML'
    });
  } catch (error) {
    console.error('Error generate QR code:', error);
    await ctx.reply('<blockquote>❌ Gagal generate QR Code. Coba lagi.</blockquote>', { parse_mode: 'HTML' });
  }
});

// Command untuk mendapatkan Pairing Code
bot.command('getpairing', async (ctx) => {
  const userId = ctx.message.from.id;
  
  if (!(isOwner(userId) || isAdmin(userId))) {
    return ctx.reply('<blockquote>❌ Hanya owner atau admin yang bisa menggunakan /getpairing.</blockquote>', { parse_mode: 'HTML' });
  }

  if (isWhatsAppConnected) {
    return ctx.reply('<blockquote>✅ WhatsApp sudah terhubung. Tidak perlu pairing code.</blockquote>', { parse_mode: 'HTML' });
  }

  if (!whatsappSock) {
    return ctx.reply('<blockquote>❌ WhatsApp belum siap. Tunggu beberapa saat.</blockquote>', { parse_mode: 'HTML' });
  }

  if (typeof whatsappSock.requestPairingCode !== 'function') {
    return ctx.reply('<blockquote>❌ Fitur pairing tidak didukung oleh sesi WhatsApp saat ini.</blockquote>', { parse_mode: 'HTML' });
  }

  try {
    const phoneNumber = ctx.message.text.split(' ')[1];
    if (!phoneNumber) {
      return ctx.reply('<blockquote>❌ Format: /getpairing [sender lo]\n\nExample: /getpairing 79946668188</blockquote>', { parse_mode: 'HTML' });
    }

    const code = await whatsappSock.requestPairingCode(phoneNumber);
    const formattedCode = code.match(/.{1,4}/g)?.join('-') || code;
    
    await ctx.reply(
      `<blockquote>📱 *PAIRING CODE WHATSAPP*\n\n` +
      `📞 Nomor: ${phoneNumber}\n` +
      `🔢 Kode: ${formattedCode}\n\n` +
      `*Cara menggunakan:*\n` +
      `1. Buka WhatsApp di ponsel Anda\n` +
      `2. Masuk ke Settings > Linked Devices > Link a Device\n` +
      `3. Pilih "Link with Phone Number"\n` +
      `4. Masukkan kode di atas\n\n` +
      `⚠️ Kode ini berlaku terbatas, segera gunakan!</blockquote>`,
      { parse_mode: 'HTML' }
    );
  } catch (error) {
    console.error('Error mendapatkan pairing code:', error);
    await ctx.reply('<blockquote>❌ Gagal mendapatkan pairing code. Pastikan nomor valid dan coba lagi.</blockquote>', { parse_mode: 'HTML' });
  }
});

// Command untuk status WhatsApp
bot.command('wastatus', async (ctx) => {
  const userId = ctx.message.from.id;
  
  if (!isAdmin(userId)) {
    return ctx.reply('<blockquote>❌ Hanya admin yang bisa mengecek status WhatsApp.</blockquote>', { parse_mode: 'HTML' });
  }

  let statusMessage = `<blockquote>📱 *STATUS WHATSAPP BOT*\n\n`;
  
  if (isWhatsAppConnected && whatsappSock) {
    statusMessage += `✅ *Status:* Terhubung\n`;
    statusMessage += `📞 *Nomor:* ${whatsappSock.user?.id || 'Tidak diketahui'}\n`;
    statusMessage += `👤 *Nama:* ${whatsappSock.user?.name || 'Tidak ada nama'}\n`;
    statusMessage += `🕒 *Reconnect Attempts:* ${reconnectAttempts}\n`;
  } else if (qrCodeString) {
    statusMessage += `📱 *Status:* Menunggu Scan QR Code\n`;
    statusMessage += `🔗 *QR Code:* Tersedia (gunakan /getqr)\n`;
    statusMessage += `🕒 *Reconnect Attempts:* ${reconnectAttempts}\n`;
  } else {
    statusMessage += `❌ *Status:* Tidak Terhubung\n`;
    statusMessage += `🔧 *Status Koneksi:* Menghubungkan...\n`;
    statusMessage += `🕒 *Reconnect Attempts:* ${reconnectAttempts}\n`;
  }
  
  statusMessage += `\nTerakhir diperbarui: ${new Date().toLocaleString('id-ID')}</blockquote>`;

  await ctx.reply(statusMessage, { parse_mode: 'HTML' });
});

// ========== COMMAND CEKBIO ==========

bot.command('cekbio', async (ctx) => {
  const chatId = ctx.message.chat.id;
  const userId = ctx.message.from.id;
  
  if (!isAllowed(userId)) {
    return ctx.reply(`<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐁𝐎𝐓𝐬 Fix Merah X CheckBio

  ⛧ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐒𝐭𝐚𝐭𝐮𝐬 : 𝐋𝐎𝐂𝐊𝐄𝐃

  𝐘𝐨𝐮 𝐡𝐚𝐯𝐞𝐧'𝐭 𝐠𝐨𝐭 𝐚𝐜𝐜𝐞𝐬𝐬 𝐲𝐞𝐭.

  𝐓𝐨 𝐜𝐨𝐧𝐭𝐢𝐧𝐮𝐞 𝐮𝐬𝐢𝐧𝐠 𝐭𝐡𝐢𝐬 𝐛𝐨𝐭,\n\n`+
    `✞ 𝐉𝐨𝐢𝐧 𝐭𝐡𝐞 𝐨𝐟𝐟𝐢𝐜𝐢𝐚𝐥 𝐜𝐡𝐚𝐧𝐧𝐞𝐥 & 𝐠𝐫𝐨𝐮𝐩\n✞ 𝐈𝐧𝐯𝐢𝐭𝐞 𝐟𝐫𝐢𝐞𝐧𝐝𝐬 𝐯𝐢𝐚 𝐫𝐞𝐟𝐞𝐫𝐫𝐚𝐥\n\n`+
    `✔ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐰𝐢𝐥𝐥 𝐛𝐞 𝐫𝐞𝐬𝐭𝐨𝐫𝐞𝐝\n   𝐚𝐟𝐭𝐞𝐫 𝐚𝐥𝐥 𝐫𝐞𝐪𝐮𝐢𝐫𝐞𝐦𝐞𝐧𝐭𝐬 𝐚𝐫𝐞 𝐜𝐨𝐦𝐩𝐥𝐞𝐭𝐞𝐝.\n\n`+
    `— ✞ YukaaOfficial.t.metampian</blockquote>`, { parse_mode: 'HTML' });
  }

  // Cek cooldown
  const cooldown = checkCooldown(userId, 'cekbio');
  if (!cooldown.allowed) {
    return ctx.reply(`<blockquote>⏰ lu harus nunggu ${cooldown.remaining} detik sabar dikit napa ngentod.</blockquote>`, { parse_mode: 'HTML' });
  }

  if (!isWhatsAppConnected || !whatsappSock) {
    return ctx.reply('<blockquote>❌ gada sender terhubung. Tunggu beberapa saat dan coba lagi.</blockquote>', { parse_mode: 'HTML' });
  }

  const messageText = ctx.message.text;
  const numbersText = messageText.replace('/cekbio', '').trim();
  const numbers = numbersText.split(/[\s,\n]+/).filter(num => num.length > 0);
  
  if (numbers.length === 0) {
    return ctx.reply(
      '<blockquote>❌ Format salah!\n\n' +
      '✅ Gunakan: `/cekbio nomor1 nomor2 nomor3`\n' +
      '📝 Contoh: `/cekbio 628123456789 628987654321`\n\n' +
      '💡 *Note:* Maksimal 300 nomor per request</blockquote>',
      { parse_mode: 'HTML' }
    );
  }

  const validNumbers = numbers.slice(0, 300).map(num => {
    let cleanNum = num.replace(/\D/g, '');
    if (cleanNum.startsWith('0')) {
      cleanNum = '62' + cleanNum.substring(1);
    } else if (cleanNum.startsWith('8')) {
      cleanNum = '62' + cleanNum;
    }
    return cleanNum;
  }).filter(num => num.length >= 10 && num.length <= 15);

  if (validNumbers.length === 0) {
    return ctx.reply('<blockquote>❌ Tidak ada nomor yang valid. Pastikan format nomor benar.</blockquote>', { parse_mode: 'HTML' });
  }

  try {
    await ctx.telegram.sendChatAction(chatId, 'typing');
    let progressMessage = await ctx.reply('<blockquote>⏳ Memulai pengecekan 0/' + validNumbers.length + ' nomor...</blockquote>', { parse_mode: 'HTML' });
    let results = [];
    let processedCount = 0;

    const updateProgress = async (current, total, currentNumber = '') => {
      const progressBar = createProgressBar(current, total);
      const message = `<blockquote>⏳ ${progressBar} ${current.toString().padStart(5)}/${total}\n📱 Sedang memproses: ${currentNumber || '...'}\n📁 Sumber: Input Manual</blockquote>`;
      
      try {
        await ctx.telegram.editMessageText(
          chatId,
          progressMessage.message_id,
          null,
          message,
          { parse_mode: 'HTML' }
        );
      } catch (error) {}
    };

    const batchSize = 20;
    
    for (let i = 0; i < validNumbers.length; i += batchSize) {
      const batch = validNumbers.slice(i, i + batchSize);
      const batchPromises = batch.map(async (num) => {
        try {
          const jid = num + "@s.whatsapp.net";
          
          const [waCheck] = await whatsappSock.onWhatsApp(jid);
          
          if (!waCheck || !waCheck.exists) {
            return {
              number: num,
              registered: false,
              bio: null,
              setAt: null,
              metaBusiness: false
            };
          }

          let bioData = null;
          let setAt = null;
          let metaBusiness = false;
          
          try {
            await new Promise(resolve => setTimeout(resolve, 500));
            
            const statusResult = await whatsappSock.fetchStatus(jid);
            if (statusResult && statusResult[0] && statusResult[0].status) {
              bioData = statusResult[0].status.status || "";
              setAt = statusResult[0].status.setAt ? new Date(statusResult[0].status.setAt) : null;
            }
          } catch (bioError) {
            bioData = "";
          }

          try {
            const businessCheck = await checkMetaBusiness(jid);
            metaBusiness = businessCheck.isBusiness;
          } catch (businessError) {
            metaBusiness = false;
          }

          const jamPercentage = getJamPercentage(bioData, setAt, metaBusiness);

          return {
            number: num,
            registered: true,
            bio: bioData,
            setAt: setAt,
            metaBusiness: metaBusiness,
            jamPercentage: jamPercentage
          };
          
        } catch (error) {
          return {
            number: num,
            registered: false,
            bio: null,
            setAt: null,
            metaBusiness: false,
            error: true
          };
        }
      });

      const batchResults = await Promise.all(batchPromises);
      results.push(...batchResults);
      processedCount += batch.length;
      
      await updateProgress(processedCount, validNumbers.length, batch[0]);
      
      if (i + batchSize < validNumbers.length) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    await ctx.telegram.editMessageText(
      chatId,
      progressMessage.message_id,
      null,
      '<blockquote>📊 bentar lagi gua cekkk...</blockquote>',
      { parse_mode: 'HTML' }
    );

    const filename = createBioResultFile(results, validNumbers.length);
    
    await ctx.replyWithDocument(
      { source: filename },
      {
        caption: `<blockquote>📋 *HASIL CEK BIO WHATSAPP DAN CEK META*\n\n` +
                `📊 Total: ${validNumbers.length} nomor\n` +
                `✅ Terdaftar: ${results.filter(r => r.registered).length}\n` +
                `❌ Tidak terdaftar: ${results.filter(r => !r.registered).length}\n` +
                `📝 Dengan bio: ${results.filter(r => r.registered && r.bio && r.bio.length > 0).length}\n` +
                `🏢 terverivikasi Meta: ${results.filter(r => r.metaBusiness).length}\n\n` +
                `🕒 ${new Date().toLocaleString('id-ID')}</blockquote>`,
        parse_mode: 'HTML'
      }
    );

    setTimeout(() => {
      try {
        fs.unlinkSync(filename);
      } catch (e) {
        console.log('Gagal menghapus file temporary:', e.message);
      }
    }, 5000);

    try {
      await ctx.telegram.deleteMessage(chatId, progressMessage.message_id);
    } catch (e) {}
  } catch (error) {
    console.error('Error dalam command cekbio:', error);
    ctx.reply('<blockquote>❌ Terjadi kesalahan sistem. Coba lagi beberapa saat.</blockquote>', { parse_mode: 'HTML' });
  }
});

// ========== COMMAND CEKBIOFILE ==========

bot.command('cekbiofile', async (ctx) => {
  const chatId = ctx.message.chat.id;
  const userId = ctx.message.from.id;
  
  if (!isAllowed(userId)) {
    return ctx.reply(`<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐁𝐎𝐓𝐬 Fix Merah X CheckBio

  ⛧ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐒𝐭𝐚𝐭𝐮𝐬 : 𝐋𝐎𝐂𝐊𝐄𝐃

  𝐘𝐨𝐮 𝐡𝐚𝐯𝐞𝐧'𝐭 𝐠𝐨𝐭 𝐚𝐜𝐜𝐞𝐬𝐬 𝐲𝐞𝐭.

  𝐓𝐨 𝐜𝐨𝐧𝐭𝐢𝐧𝐮𝐞 𝐮𝐬𝐢𝐧𝐠 𝐭𝐡𝐢𝐬 𝐛𝐨𝐭,\n\n`+
    `✞ 𝐉𝐨𝐢𝐧 𝐭𝐡𝐞 𝐨𝐟𝐟𝐢𝐜𝐢𝐚𝐥 𝐜𝐡𝐚𝐧𝐧𝐞𝐥 & 𝐠𝐫𝐨𝐮𝐩\n✞ 𝐈𝐧𝐯𝐢𝐭𝐞 𝐟𝐫𝐢𝐞𝐧𝐝𝐬 𝐯𝐢𝐚 𝐫𝐞𝐟𝐞𝐫𝐫𝐚𝐥\n\n`+
    `✔ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐰𝐢𝐥𝐥 𝐛𝐞 𝐫𝐞𝐬𝐭𝐨𝐫𝐞𝐝\n   𝐚𝐟𝐭𝐞𝐫 𝐚𝐥𝐥 𝐫𝐞𝐪𝐮𝐢𝐫𝐞𝐦𝐞𝐧𝐭𝐬 𝐚𝐫𝐞 𝐜𝐨𝐦𝐩𝐥𝐞𝐭𝐞𝐝.\n\n`+
    `— ✞ YukaaOfficial.t.metampian</blockquote>`, { parse_mode: 'HTML' });
  }

  const cooldown = checkCooldown(userId, 'file');
  if (!cooldown.allowed) {
    return ctx.reply(`<blockquote>⏰ Kamu harus menunggu ${cooldown.remaining} detik sebelum bisa menggunakan fitur ini lagi.</blockquote>`, { parse_mode: 'HTML' });
  }

  if (!isWhatsAppConnected || !whatsappSock) {
    return ctx.reply('<blockquote>❌ WhatsApp belum terhubung. Tunggu beberapa saat dan coba lagi.</blockquote>', { parse_mode: 'HTML' });
  }

  if (!ctx.message.reply_to_message) {
    return ctx.reply(
      '<blockquote>❌ Format salah!\n\n' +
      '✅ Gunakan: Reply file TXT/CSV/XLSX dengan command `/cekbiofile`\n' +
      '📝 Contoh: Kirim file berisi nomor, lalu reply file tersebut dengan `/cekbiofile`\n\n' +
      '💡 *Note:* Mendukung format TXT, CSV, dan XLSX\n' +
      '💡 *Fitur:* Tidak ada batasan jumlah nomor</blockquote>',
      { parse_mode: 'HTML' }
    );
  }

  const repliedMessage = ctx.message.reply_to_message;

  if (!repliedMessage.document) {
    return ctx.reply('<blockquote>❌ Harap reply ke file TXT/CSV/XLSX yang berisi daftar nomor.</blockquote>', { parse_mode: 'HTML' });
  }

  const fileName = repliedMessage.document.file_name || '';
  const supportedFormats = ['txt', 'csv', 'xlsx'];
  const fileExtension = fileName.toLowerCase().split('.').pop();

  if (!supportedFormats.includes(fileExtension)) {
    return ctx.reply('<blockquote>❌ Format file tidak didukung. Gunakan file TXT, CSV, atau XLSX.</blockquote>', { parse_mode: 'HTML' });
  }

  try {
    await ctx.telegram.sendChatAction(chatId, 'typing');
    
    const fileBuffer = await downloadTelegramFile(repliedMessage.document.file_id, fileName);
    const numbers = await processFile(fileBuffer, fileName);
    
    if (numbers.length === 0) {
      return ctx.reply('<blockquote>❌ File tidak berisi nomor yang valid.</blockquote>', { parse_mode: 'HTML' });
    }

    const validNumbers = numbers.map(num => {
      let cleanNum = num.replace(/\D/g, '');
      if (cleanNum.startsWith('0')) {
        cleanNum = '62' + cleanNum.substring(1);
      } else if (cleanNum.startsWith('8')) {
        cleanNum = '62' + cleanNum;
      }
      return cleanNum;
    }).filter(num => num.length >= 10 && num.length <= 15);

    if (validNumbers.length === 0) {
      return ctx.reply('<blockquote>❌ Tidak ada nomor yang valid dalam file.</blockquote>', { parse_mode: 'HTML' });
    }

    if (validNumbers.length > 1000) {
      await ctx.reply(`<blockquote>⚠️ Peringatan: Anda akan memproses ${validNumbers.length} nomor. Proses mungkin memakan waktu lama.</blockquote>`, { parse_mode: 'HTML' });
    }

    let progressMessage = await ctx.reply('<blockquote>⏳ Memulai pengecekan 0/' + validNumbers.length + ' nomor...</blockquote>', { parse_mode: 'HTML' });
    let results = [];
    let processedCount = 0;

    const fileSourceType = getFileSourceType(fileName);

    const updateProgress = async (current, total, currentNumber = '') => {
      const progressBar = createProgressBar(current, total);
      const message = `<blockquote>⏳ ${progressBar} ${current.toString().padStart(5)}/${total}\n📱 Sedang memproses: ${currentNumber || '...'}\n📁 Sumber: ${fileSourceType}</blockquote>`;
      
      try {
        await ctx.telegram.editMessageText(
          chatId,
          progressMessage.message_id,
          null,
          message,
          { parse_mode: 'HTML' }
        );
      } catch (error) {}
    };

    const batchSize = 20;
    
    for (let i = 0; i < validNumbers.length; i += batchSize) {
      const batch = validNumbers.slice(i, i + batchSize);
      const batchPromises = batch.map(async (num) => {
        try {
          const jid = num + "@s.whatsapp.net";
          
          const [waCheck] = await whatsappSock.onWhatsApp(jid);
          
          if (!waCheck || !waCheck.exists) {
            return {
              number: num,
              registered: false,
              bio: null,
              setAt: null,
              metaBusiness: false
            };
          }

          let bioData = null;
          let setAt = null;
          let metaBusiness = false;
          
          try {
            await new Promise(resolve => setTimeout(resolve, 500));
            
            const statusResult = await whatsappSock.fetchStatus(jid);
            if (statusResult && statusResult[0] && statusResult[0].status) {
              bioData = statusResult[0].status.status || "";
              setAt = statusResult[0].status.setAt ? new Date(statusResult[0].status.setAt) : null;
            }
          } catch (bioError) {
            bioData = "";
          }

          try {
            const businessCheck = await checkMetaBusiness(jid);
            metaBusiness = businessCheck.isBusiness;
          } catch (businessError) {
            metaBusiness = false;
          }

          const jamPercentage = getJamPercentage(bioData, setAt, metaBusiness);

          return {
            number: num,
            registered: true,
            bio: bioData,
            setAt: setAt,
            metaBusiness: metaBusiness,
            jamPercentage: jamPercentage
          };
          
        } catch (error) {
          return {
            number: num,
            registered: false,
            bio: null,
            setAt: null,
            metaBusiness: false,
            error: true
          };
        }
      });

      const batchResults = await Promise.all(batchPromises);
      results.push(...batchResults);
      processedCount += batch.length;
      
      await updateProgress(processedCount, validNumbers.length, batch[0]);
      
      if (i + batchSize < validNumbers.length) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    await ctx.telegram.editMessageText(
      chatId,
      progressMessage.message_id,
      null,
      '<blockquote>📊 Menyusun hasil...</blockquote>',
      { parse_mode: 'HTML' }
    );

    const filename = createBioResultFile(results, validNumbers.length, fileSourceType);
    
    await ctx.replyWithDocument(
      { source: filename },
      {
        caption: `<blockquote>📋 *HASIL CEK BIO WHATSAPP DARI ${fileSourceType.toUpperCase()}*\n\n` +
                `📊 Total: ${validNumbers.length} nomor\n` +
                `✅ Terdaftar: ${results.filter(r => r.registered).length}\n` +
                `❌ Tidak terdaftar: ${results.filter(r => !r.registered).length}\n` +
                `📝 Dengan bio: ${results.filter(r => r.registered && r.bio && r.bio.length > 0).length}\n` +
                `🏢 Meta Business: ${results.filter(r => r.metaBusiness).length}\n\n` +
                `📁 File: ${fileName}\n` +
                `🕒 ${new Date().toLocaleString('id-ID')}</blockquote>`,
        parse_mode: 'HTML'
      }
    );

    setTimeout(() => {
      try {
        fs.unlinkSync(filename);
      } catch (e) {
        console.log('Gagal menghapus file temporary:', e.message);
      }
    }, 5000);

    try {
      await ctx.telegram.deleteMessage(chatId, progressMessage.message_id);
    } catch (e) {}
  } catch (error) {
    console.error('Error dalam command cekbiofile:', error);
    ctx.reply(`<blockquote>❌ Terjadi kesalahan sistem: ${error.message}. Pastikan file berisi nomor yang valid dan coba lagi.</blockquote>`, { parse_mode: 'HTML' });
  }
});

// ========== COMMAND CEKNOMORTERDAFTAR ==========

bot.command('ceknomorterdaftar', async (ctx) => {
  const userId = ctx.message.from.id;
  
  if (!isAllowed(userId)) {
    return ctx.reply(`<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐁𝐎𝐓𝐬 Fix Merah X CheckBio

  ⛧ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐒𝐭𝐚𝐭𝐮𝐬 : 𝐋𝐎𝐂𝐊𝐄𝐃

  𝐘𝐨𝐮 𝐡𝐚𝐯𝐞𝐧'𝐭 𝐠𝐨𝐭 𝐚𝐜𝐜𝐞𝐬𝐬 𝐲𝐞𝐭.

  𝐓𝐨 𝐜𝐨𝐧𝐭𝐢𝐧𝐮𝐞 𝐮𝐬𝐢𝐧𝐠 𝐭𝐡𝐢𝐬 𝐛𝐨𝐭,\n\n`+
    `✞ 𝐉𝐨𝐢𝐧 𝐭𝐡𝐞 𝐨𝐟𝐟𝐢𝐜𝐢𝐚𝐥 𝐜𝐡𝐚𝐧𝐧𝐞𝐥 & 𝐠𝐫𝐨𝐮𝐩\n✞ 𝐈𝐧𝐯𝐢𝐭𝐞 𝐟𝐫𝐢𝐞𝐧𝐝𝐬 𝐯𝐢𝐚 𝐫𝐞𝐟𝐞𝐫𝐫𝐚𝐥\n\n`+
    `✔ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐰𝐢𝐥𝐥 𝐛𝐞 𝐫𝐞𝐬𝐭𝐨𝐫𝐞𝐝\n   𝐚𝐟𝐭𝐞𝐫 𝐚𝐥𝐥 𝐫𝐞𝐪𝐮𝐢𝐫𝐞𝐦𝐞𝐧𝐭𝐬 𝐚𝐫𝐞 𝐜𝐨𝐦𝐩𝐥𝐞𝐭𝐞𝐝.\n\n`+
    `— ✞ YukaaOfficial.t.metampian</blockquote>`, { parse_mode: 'HTML' });
  }

  const cooldown = checkCooldown(userId, 'file');
  if (!cooldown.allowed) {
    return ctx.reply(`<blockquote>⏰ Kamu harus menunggu ${cooldown.remaining} detik sebelum bisa menggunakan fitur ini lagi.</blockquote>`, { parse_mode: 'HTML' });
  }

  if (!isWhatsAppConnected || !whatsappSock) {
    return ctx.reply('<blockquote>❌ WhatsApp belum terhubung. Tunggu beberapa saat dan coba lagi.</blockquote>', { parse_mode: 'HTML' });
  }

  const messageText = ctx.message.text;
  const numbersText = messageText.replace('/ceknomorterdaftar', '').trim();
  const numbers = numbersText.split(/[\s,\n]+/).filter(num => num.length > 0);
  
  if (numbers.length === 0) {
    return ctx.reply('<blockquote>❌ Format: /ceknomorterdaftar <nomor1> <nomor2> ...\n\n💡 Maksimal 300 nomor per request</blockquote>', { parse_mode: 'HTML' });
  }

  const validNumbers = numbers.slice(0, 300).map(num => {
    let cleanNum = num.replace(/\D/g, '');
    if (cleanNum.startsWith('0')) {
      cleanNum = '62' + cleanNum.substring(1);
    } else if (cleanNum.startsWith('8')) {
      cleanNum = '62' + cleanNum;
    }
    return cleanNum;
  }).filter(num => num.length >= 10 && num.length <= 15);

  if (validNumbers.length === 0) {
    return ctx.reply('<blockquote>❌ Tidak ada nomor yang valid.</blockquote>', { parse_mode: 'HTML' });
  }

  try {
    await ctx.telegram.sendChatAction(ctx.message.chat.id, 'typing');
    
    const progressMessage = await ctx.reply('<blockquote>⏳ Memulai pengecekan status 0/' + validNumbers.length + ' nomor...</blockquote>', { parse_mode: 'HTML' });
    let registered = [];
    let notRegistered = [];

    const batchSize = 20;
    
    for (let i = 0; i < validNumbers.length; i += batchSize) {
      const batch = validNumbers.slice(i, i + batchSize);
      
      const batchPromises = batch.map(async (num) => {
        try {
          const jid = num + "@s.whatsapp.net";
          const [waCheck] = await whatsappSock.onWhatsApp(jid);
          
          if (waCheck && waCheck.exists) {
            return { num, status: 'registered' };
          } else {
            return { num, status: 'not_registered' };
          }
        } catch (e) {
          return { num, status: 'error' };
        }
      });

      const batchResults = await Promise.all(batchPromises);
      
      batchResults.forEach(result => {
        if (result.status === 'registered') {
          registered.push(result.num);
        } else {
          notRegistered.push(result.num);
        }
      });

      const processed = Math.min(i + batchSize, validNumbers.length);
      try {
        await ctx.telegram.editMessageText(
          ctx.message.chat.id,
          progressMessage.message_id,
          null,
          `<blockquote>⏳ Memeriksa ${processed}/${validNumbers.length} nomor...</blockquote>`,
          { parse_mode: 'HTML' }
        );
      } catch (e) {}

      if (i + batchSize < validNumbers.length) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }

    let fileContent = `<blockquote>📊 Hasil cek status ${validNumbers.length} nomor\n\n`;

    if (registered.length) {
      fileContent += `✅ Terdaftar (${registered.length}):\n`;
      registered.forEach((num, idx) => {
        fileContent += `${idx + 1}. ${num}\n`;
      });
      fileContent += `\n`;
    }

    if (notRegistered.length) {
      fileContent += `❌ Tidak terdaftar (${notRegistered.length}):\n`;
      notRegistered.forEach((num, idx) => {
        fileContent += `${idx + 1}. ${num}\n`;
      });
    }
    fileContent += '</blockquote>';

    const filename = `status_result_${Date.now()}.txt`;
    fs.writeFileSync(filename, fileContent);

    await ctx.replyWithDocument(
      { source: filename },
      { caption: `<blockquote>📊 Hasil pengecekan status ${validNumbers.length} nomor selesai!</blockquote>`, parse_mode: 'HTML' }
    );
    
    try {
      await ctx.telegram.deleteMessage(ctx.message.chat.id, progressMessage.message_id);
    } catch (e) {}
    
    fs.unlinkSync(filename);
  } catch (error) {
    console.error('Error dalam command ceknomorterdaftar:', error);
    ctx.reply('<blockquote>❌ Terjadi kesalahan sistem.</blockquote>', { parse_mode: 'HTML' });
  }
});

// ========== COMMAND CEKRANGE ==========

bot.command('cekrange', async (ctx) => {
  const userId = ctx.message.from.id;
  
  if (!isAllowed(userId)) {
    return ctx.reply(`<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐁𝐎𝐓𝐬 Fix Merah X CheckBio

  ⛧ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐒𝐭𝐚𝐭𝐮𝐬 : 𝐋𝐎𝐂𝐊𝐄𝐃

  𝐘𝐨𝐮 𝐡𝐚𝐯𝐞𝐧'𝐭 𝐠𝐨𝐭 𝐚𝐜𝐜𝐞𝐬𝐬 𝐲𝐞𝐭.

  𝐓𝐨 𝐜𝐨𝐧𝐭𝐢𝐧𝐮𝐞 𝐮𝐬𝐢𝐧𝐠 𝐭𝐡𝐢𝐬 𝐛𝐨𝐭,\n\n`+
    `✞ 𝐉𝐨𝐢𝐧 𝐭𝐡𝐞 𝐨𝐟𝐟𝐢𝐜𝐢𝐚𝐥 𝐜𝐡𝐚𝐧𝐧𝐞𝐥 & 𝐠𝐫𝐨𝐮𝐩\n✞ 𝐈𝐧𝐯𝐢𝐭𝐞 𝐟𝐫𝐢𝐞𝐧𝐝𝐬 𝐯𝐢𝐚 𝐫𝐞𝐟𝐞𝐫𝐫𝐚𝐥\n\n`+
    `✔ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐰𝐢𝐥𝐥 𝐛𝐞 𝐫𝐞𝐬𝐭𝐨𝐫𝐞𝐝\n   𝐚𝐟𝐭𝐞𝐫 𝐚𝐥𝐥 𝐫𝐞𝐪𝐮𝐢𝐫𝐞𝐦𝐞𝐧𝐭𝐬 𝐚𝐫𝐞 𝐜𝐨𝐦𝐩𝐥𝐞𝐭𝐞𝐝.\n\n`+
    `— ✞ YukaaOfficial.t.metampian</blockquote>`, { parse_mode: 'HTML' });
  }

  const cooldown = checkCooldown(userId, 'file');
  if (!cooldown.allowed) {
    return ctx.reply(`<blockquote>⏰ Kamu harus menunggu ${cooldown.remaining} detik sebelum bisa menggunakan fitur ini lagi.</blockquote>`, { parse_mode: 'HTML' });
  }

  if (!isWhatsAppConnected || !whatsappSock) {
    return ctx.reply('<blockquote>❌ WhatsApp belum terhubung. Tunggu beberapa saat dan coba lagi.</blockquote>', { parse_mode: 'HTML' });
  }

  const messageText = ctx.message.text;
  const args = messageText.replace('/cekrange', '').trim().split(/\s+/);
  
  if (args.length < 3) {
    return ctx.reply(
      '<blockquote>❌ Format: /cekrange <prefix> <start> <end>\n\n' +
      '📝 Contoh: `/cekrange 628 1234 1250`\n' +
      '💡 *Note:* Prefix akan digabung dengan angka range\n' +
      '💡 Maksimal 300 nomor per request</blockquote>',
      { parse_mode: 'HTML' }
    );
  }

  const prefix = args[0];
  const start = parseInt(args[1]);
  const end = parseInt(args[2]);

  if (isNaN(start) || isNaN(end)) {
    return ctx.reply('<blockquote>❌ Start dan end harus berupa angka.</blockquote>', { parse_mode: 'HTML' });
  }

  const range = end - start + 1;
  if (range > 300) {
    return ctx.reply(`<blockquote>❌ Range terlalu besar. Maksimal 300 nomor, kamu meminta ${range} nomor.</blockquote>`, { parse_mode: 'HTML' });
  }

  if (range <= 0) {
    return ctx.reply('<blockquote>❌ Range tidak valid. End harus lebih besar dari start.</blockquote>', { parse_mode: 'HTML' });
  }

  let cleanPrefix = prefix.replace(/\D/g, '');
  if (cleanPrefix.startsWith('0')) {
    cleanPrefix = '62' + cleanPrefix.substring(1);
  } else if (cleanPrefix.startsWith('8')) {
    cleanPrefix = '62' + cleanPrefix;
  }

  const numbers = [];
  for (let i = start; i <= end; i++) {
    numbers.push(cleanPrefix + i);
  }

  try {
    await ctx.telegram.sendChatAction(ctx.message.chat.id, 'typing');
    
    const progressMessage = await ctx.reply('<blockquote>⏳ Memulai pengecekan range 0/' + numbers.length + ' nomor...</blockquote>', { parse_mode: 'HTML' });
    let registered = [];
    let notRegistered = [];

    const batchSize = 20;
    
    for (let i = 0; i < numbers.length; i += batchSize) {
      const batch = numbers.slice(i, i + batchSize);
      
      const batchPromises = batch.map(async (num) => {
        try {
          const jid = num + "@s.whatsapp.net";
          const [waCheck] = await whatsappSock.onWhatsApp(jid);
          
          if (waCheck && waCheck.exists) {
            return { num, status: 'registered' };
          } else {
            return { num, status: 'not_registered' };
          }
        } catch (e) {
          return { num, status: 'error' };
        }
      });

      const batchResults = await Promise.all(batchPromises);
      
      batchResults.forEach(result => {
        if (result.status === 'registered') {
          registered.push(result.num);
        } else {
          notRegistered.push(result.num);
        }
      });

      const processed = Math.min(i + batchSize, numbers.length);
      try {
        await ctx.telegram.editMessageText(
          ctx.message.chat.id,
          progressMessage.message_id,
          null,
          `<blockquote>⏳ Memeriksa ${processed}/${numbers.length} nomor...</blockquote>`,
          { parse_mode: 'HTML' }
        );
      } catch (e) {}

      if (i + batchSize < numbers.length) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }

    let fileContent = `<blockquote>📊 Hasil cek range ${numbers.length} nomor\n\n`;
    fileContent += `Prefix: ${prefix}\n`;
    fileContent += `Range: ${start} - ${end}\n`;
    fileContent += `Prefix Clean: ${cleanPrefix}\n\n`;

    if (registered.length) {
      fileContent += `✅ Terdaftar (${registered.length}):\n`;
      registered.forEach((num, idx) => {
        fileContent += `${idx + 1}. ${num}\n`;
      });
      fileContent += `\n`;
    }

    if (notRegistered.length) {
      fileContent += `❌ Tidak terdaftar (${notRegistered.length}):\n`;
      notRegistered.forEach((num, idx) => {
        fileContent += `${idx + 1}. ${num}\n`;
      });
    }
    fileContent += '</blockquote>';

    const filename = `range_result_${Date.now()}.txt`;
    fs.writeFileSync(filename, fileContent);

    await ctx.replyWithDocument(
      { source: filename },
      { 
        caption: `<blockquote>📊 Hasil pengecekan range ${start}-${end} selesai!\n` +
                `✅ Terdaftar: ${registered.length}\n` +
                `❌ Tidak terdaftar: ${notRegistered.length}\n` +
                `🔢 Prefix: ${cleanPrefix}</blockquote>`,
        parse_mode: 'HTML'
      }
    );
    
    try {
      await ctx.telegram.deleteMessage(ctx.message.chat.id, progressMessage.message_id);
    } catch (e) {}
    
    fs.unlinkSync(filename);
  } catch (error) {
    console.error('Error dalam command cekrange:', error);
    ctx.reply('<blockquote>❌ Terjadi kesalahan sistem.</blockquote>', { parse_mode: 'HTML' });
  }
});

// ========== COMMAND CEKREPE ==========

bot.command('cekrepe', async (ctx) => {
  const userId = ctx.message.from.id;
  
  if (!isAllowed(userId)) {
    return ctx.reply(`<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐁𝐎𝐓𝐬 Fix Merah X CheckBio

  ⛧ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐒𝐭𝐚𝐭𝐮𝐬 : 𝐋𝐎𝐂𝐊𝐄𝐃

  𝐘𝐨𝐮 𝐡𝐚𝐯𝐞𝐧'𝐭 𝐠𝐨𝐭 𝐚𝐜𝐜𝐞𝐬𝐬 𝐲𝐞𝐭.

  𝐓𝐨 𝐜𝐨𝐧𝐭𝐢𝐧𝐮𝐞 𝐮𝐬𝐢𝐧𝐠 𝐭𝐡𝐢𝐬 𝐛𝐨𝐭,\n\n`+
    `✞ 𝐉𝐨𝐢𝐧 𝐭𝐡𝐞 𝐨𝐟𝐟𝐢𝐜𝐢𝐚𝐥 𝐜𝐡𝐚𝐧𝐧𝐞𝐥 & 𝐠𝐫𝐨𝐮𝐩\n✞ 𝐈𝐧𝐯𝐢𝐭𝐞 𝐟𝐫𝐢𝐞𝐧𝐝𝐬 𝐯𝐢𝐚 𝐫𝐞𝐟𝐞𝐫𝐫𝐚𝐥\n\n`+
    `✔ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐰𝐢𝐥𝐥 𝐛𝐞 𝐫𝐞𝐬𝐭𝐨𝐫𝐞𝐝\n   𝐚𝐟𝐭𝐞𝐫 𝐚𝐥𝐥 𝐫𝐞𝐪𝐮𝐢𝐫𝐞𝐦𝐞𝐧𝐭𝐬 𝐚𝐫𝐞 𝐜𝐨𝐦𝐩𝐥𝐞𝐭𝐞𝐝.\n\n`+
    `— ✞ YukaaOfficial.t.metampian</blockquote>`, { parse_mode: 'HTML' });
  }

  const cooldown = checkCooldown(userId, 'file');
  if (!cooldown.allowed) {
    return ctx.reply(`<blockquote>⏰ Kamu harus menunggu ${cooldown.remaining} detik sebelum bisa menggunakan fitur ini lagi.</blockquote>`, { parse_mode: 'HTML' });
  }

  if (!isWhatsAppConnected || !whatsappSock) {
    return ctx.reply('<blockquote>❌ WhatsApp belum terhubung. Tunggu beberapa saat dan coba lagi.</blockquote>', { parse_mode: 'HTML' });
  }

  const messageText = ctx.message.text;
  const numbersText = messageText.replace('/cekrepe', '').trim();
  const numbers = numbersText.split(/[\s,\n]+/).filter(num => num.length > 0);
  
  if (numbers.length === 0) {
    return ctx.reply('<blockquote>❌ Format: /cekrepe <nomor1> <nomor2> ...\n\n💡 Maksimal 300 nomor per request</blockquote>', { parse_mode: 'HTML' });
  }

  const validNumbers = numbers.slice(0, 300).map(num => {
    let cleanNum = num.replace(/\D/g, '');
    if (cleanNum.startsWith('0')) {
      cleanNum = '62' + cleanNum.substring(1);
    } else if (cleanNum.startsWith('8')) {
      cleanNum = '62' + cleanNum;
    }
    return cleanNum;
  }).filter(num => num.length >= 10 && num.length <= 15);

  if (validNumbers.length === 0) {
    return ctx.reply('<blockquote>❌ Tidak ada nomor yang valid.</blockquote>', { parse_mode: 'HTML' });
  }

  try {
    await ctx.telegram.sendChatAction(ctx.message.chat.id, 'typing');
    
    const progressMessage = await ctx.reply('<blockquote>⏳ Memulai pengecekan nokos repe 0/' + validNumbers.length + ' nomor...</blockquote>', { parse_mode: 'HTML' });
    
    const registeredRepe = [];
    const notRegisteredRepe = [];
    const notRepeNumbers = {
      registered: [],
      notRegistered: []
    };

    const batchSize = 20;
    
    for (let i = 0; i < validNumbers.length; i += batchSize) {
      const batch = validNumbers.slice(i, i + batchSize);
      
      const batchPromises = batch.map(async (num) => {
        try {
          const jid = num + "@s.whatsapp.net";
          const [waCheck] = await whatsappSock.onWhatsApp(jid);
          const isRepe = isRepeNumber(num);
          
          if (waCheck && waCheck.exists) {
            if (isRepe) {
              return { num, status: 'registered_repe', repe: true };
            } else {
              return { num, status: 'registered_normal', repe: false };
            }
          } else {
            if (isRepe) {
              return { num, status: 'not_registered_repe', repe: true };
            } else {
              return { num, status: 'not_registered_normal', repe: false };
            }
          }
        } catch (e) {
          return { num, status: 'error', repe: false };
        }
      });

      const batchResults = await Promise.all(batchPromises);
      
      batchResults.forEach(result => {
        if (result.status === 'registered_repe') {
          registeredRepe.push({ number: result.num, percentage: getVerificationPercentage(result.num) });
        } else if (result.status === 'not_registered_repe') {
          notRegisteredRepe.push(result.num);
        } else if (result.status === 'registered_normal') {
          notRepeNumbers.registered.push(result.num);
        } else if (result.status === 'not_registered_normal') {
          notRepeNumbers.notRegistered.push(result.num);
        }
      });

      const processed = Math.min(i + batchSize, validNumbers.length);
      try {
        await ctx.telegram.editMessageText(
          ctx.message.chat.id,
          progressMessage.message_id,
          null,
          `<blockquote>⏳ Memeriksa ${processed}/${validNumbers.length} nomor...</blockquote>`,
          { parse_mode: 'HTML' }
        );
      } catch (e) {}

      if (i + batchSize < validNumbers.length) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }

    const filename = createRepeResultFile(registeredRepe, notRegisteredRepe, notRepeNumbers);

    await ctx.replyWithDocument(
      { source: filename },
      {
        caption: `<blockquote>📋 *HASIL CEK NOKOS REPE*\n\n` +
                `📊 Total: ${validNumbers.length} nomor\n` +
                `🔢 Nokos Repe Terdaftar: ${registeredRepe.length}\n` +
                `🔢 Nokos Repe Tidak Terdaftar: ${notRegisteredRepe.length}\n` +
                `📱 Nomor Biasa Terdaftar: ${notRepeNumbers.registered.length}\n` +
                `📱 Nomor Biasa Tidak Terdaftar: ${notRepeNumbers.notRegistered.length}\n\n` +
                `🕒 ${new Date().toLocaleString('id-ID')}</blockquote>`,
        parse_mode: 'HTML'
      }
    );

    try {
      await ctx.telegram.deleteMessage(ctx.message.chat.id, progressMessage.message_id);
    } catch (e) {}
    
    setTimeout(() => {
      try {
        fs.unlinkSync(filename);
      } catch (e) {
        console.log('Gagal menghapus file temporary:', e.message);
      }
    }, 5000);

  } catch (error) {
    console.error('Error dalam command cekrepe:', error);
    ctx.reply('<blockquote>❌ Terjadi kesalahan sistem.</blockquote>', { parse_mode: 'HTML' });
  }
});

// ========== COMMAND BANDING (FIXREAD) ==========

bot.command('fixread', async (ctx) => {
  const userId = ctx.message.from.id;
  
  if (!isAllowed(userId)) {
    return ctx.reply(`<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐁𝐎𝐓𝐬 Fix Merah X CheckBio

  ⛧ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐒𝐭𝐚𝐭𝐮𝐬 : 𝐋𝐎𝐂𝐊𝐄𝐃

  𝐘𝐨𝐮 𝐡𝐚𝐯𝐞𝐧'𝐭 𝐠𝐨𝐭 𝐚𝐜𝐜𝐞𝐬𝐬 𝐲𝐞𝐭.

  𝐓𝐨 𝐜𝐨𝐧𝐭𝐢𝐧𝐮𝐞 𝐮𝐬𝐢𝐧𝐠 𝐭𝐡𝐢𝐬 𝐛𝐨𝐭,\n\n`+
    `✞ 𝐉𝐨𝐢𝐧 𝐭𝐡𝐞 𝐨𝐟𝐟𝐢𝐜𝐢𝐚𝐥 𝐜𝐡𝐚𝐧𝐧𝐞𝐥 & 𝐠𝐫𝐨𝐮𝐩\n✞ 𝐈𝐧𝐯𝐢𝐭𝐞 𝐟𝐫𝐢𝐞𝐧𝐝𝐬 𝐯𝐢𝐚 𝐫𝐞𝐟𝐞𝐫𝐫𝐚𝐥\n\n`+
    `✔ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐰𝐢𝐥𝐥 𝐛𝐞 𝐫𝐞𝐬𝐭𝐨𝐫𝐞𝐝\n   𝐚𝐟𝐭𝐞𝐫 𝐚𝐥𝐥 𝐫𝐞𝐪𝐮𝐢𝐫𝐞𝐦𝐞𝐧𝐭𝐬 𝐚𝐫𝐞 𝐜𝐨𝐦𝐩𝐥𝐞𝐭𝐞𝐝.\n\n`+
    `— ✞ YukaaOfficial.t.metampian</blockquote>`, { parse_mode: 'HTML' });
  }

  const cooldown = checkCooldown(userId, 'cekbio');
  if (!cooldown.allowed) {
    return ctx.reply(`<blockquote>⏰ Kamu harus menunggu ${cooldown.remaining} detik sebelum bisa menggunakan fitur ini lagi.</blockquote>`, { parse_mode: 'HTML' });
  }

  const messageText = ctx.message.text;
  const args = messageText.replace('/fixread', '').trim().split(/\s+/);
  
  if (args.length === 0 || !args[0]) {
    return ctx.reply('<blockquote>❌ Format: /fixread <nomor_whatsapp>\n\n📝 Contoh: `/fixread 628123456789`</blockquote>', { parse_mode: 'HTML' });
  }

  let number = args[0].replace(/\D/g, '');
  if (number.startsWith('0')) {
    number = '62' + number.substring(1);
  } else if (number.startsWith('8')) {
    number = '62' + number;
  }

  if (number.length < 10 || number.length > 15) {
    return ctx.reply('<blockquote>❌ Format nomor tidak valid.</blockquote>', { parse_mode: 'HTML' });
  }

  await ctx.telegram.sendChatAction(ctx.message.chat.id, 'typing');
  
  const randomName = getRandomName();
  const appealMessage = getRandomAppealMessage(randomName, number);
  const percentage = getVerificationPercentage(number);

  const resultText = 
    `<blockquote>📋 *HASIL BANDING WHATSAPP*\n\n` +
    `📱 Nomor: +${number}\n` +
    `👤 Nama: ${randomName}\n` +
    `📊 Persentase Verifikasi: ${percentage}%\n\n` +
    `📝 *Pesan Banding:*\n${appealMessage}\n\n` +
    `📧 *Email WhatsApp:*\n${WHATSAPP_EMAIL}\n\n` +
    `💡 *Tips:* Kirim pesan di atas ke email WhatsApp untuk proses banding.</blockquote>`;

  await ctx.reply(resultText, { parse_mode: 'HTML' });
});

// ========== FUNGSI REFERRAL ==========

async function processReferral(ctx, referrerId, newUserId) {
  const newUserIdStr = newUserId.toString();
  const referrerIdStr = referrerId.toString();

  if (referrerIdStr === newUserIdStr || !referrerIdStr) return;
  
  const refs = loadRefs();

  if (refs[newUserIdStr] && refs[newUserIdStr].referredBy) {
    return;
  }

  if (!refs[newUserIdStr]) {
    refs[newUserIdStr] = { invited: [], bonusChecks: 0, totalInvited: 0, referredBy: referrerIdStr };
  } else {
    refs[newUserIdStr].referredBy = referrerIdStr;
  }
  
  saveRefs(refs);

  const userName = ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name;
  try {
      await ctx.telegram.sendMessage(
          referrerIdStr,
          `<blockquote>📢 <b>𝙽𝚘𝚝𝚒𝚏𝚒𝚔𝚊𝚜𝚒 𝚁𝚎𝚏𝚎𝚛𝚛𝚊𝚕</b>\n👤 ${userName} ʙᴀʀᴜ sᴀᴊᴀ ᴊᴏɪɴ ᴍᴇɴɢɢᴜɴᴀᴋᴀɴ ʟɪɴᴋ ʀᴇғᴇʀʀᴀʟ ᴋᴀᴍᴜ. ʙᴏɴᴜs ʙᴇʟᴜᴍ ᴅɪʙᴇʀɪᴋᴀɴ ɪᴀ ʜᴀʀᴜs ᴍᴇɴʏᴇʟᴇsᴀɪᴋᴀɴ ᴠᴇʀɪғɪᴋᴀsɪ ᴋᴇᴀɴɢɢᴏᴛᴀᴀɴ ɢʀᴜᴘ + ᴄʜᴀɴɴᴇʟ ᴛᴇʀʟᴇʙɪʜ ᴅᴀʜᴜʟᴜ.</blockquote>`,
          { parse_mode: 'HTML' }
      );
  } catch (err) {
      console.warn(`⚠️ Gagal kirim notif join ke ${referrerIdStr}:`, err.message);
  }
}

async function checkAndGrantReferralBonus(ctx, newUserId) {
    const newUserIdStr = newUserId.toString();
    const refs = loadRefs();
    
    if (!refs[newUserIdStr] || !refs[newUserIdStr].referredBy) return false;
    
    const referrerIdStr = refs[newUserIdStr].referredBy;
    
    if (!refs[referrerIdStr]) {
        refs[referrerIdStr] = { invited: [], bonusChecks: 0, totalInvited: 0 };
    }
    
    if (refs[referrerIdStr].invited.includes(newUserIdStr)) return false;

    refs[referrerIdStr].invited.push(newUserIdStr);
    
    const invitedCount = refs[referrerIdStr].invited.length;
    const totalBonusesEarned = Math.floor(invitedCount / REFERRAL_COUNT_NEEDED) * REFERRAL_BONUS_FIX;
    const currentTotalInvited = refs[referrerIdStr].totalInvited || 0;
    
    if (totalBonusesEarned > currentTotalInvited) {
        const newBonus = totalBonusesEarned - currentTotalInvited;
        
        refs[referrerIdStr].bonusChecks = (refs[referrerIdStr].bonusChecks || 0) + newBonus;
        refs[referrerIdStr].totalInvited = totalBonusesEarned;
        
        saveRefs(refs);

        try {
            await ctx.telegram.sendMessage(
                referrerIdStr, 
                `🎉 **𝙍𝙀𝙁𝙀𝙍𝙍𝘼𝙇 𝘽𝙊𝙉𝙐𝙎 𝘿𝙄𝙏𝙀𝙍𝙄𝙈𝘼** 🎉\n\n` + 
                `User yang diundang: ${ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name} telah lolos verifikasi keanggotaan !\n` +
                `Total ${invitedCount} user berhasil Anda undang.\n` + 
                `Anda mendapatkan **+${newBonus}** limit /fix.`,
                { parse_mode: 'HTML' }
            );
        } catch (e) { 
            console.error(`Gagal kirim bonus notif ke ${referrerIdStr}:`, e); 
        }
    } else {
        saveRefs(refs);
    }

    return true; 
}

// Cek apakah user sudah join grup dan channel yang wajib
async function checkGroupAndChannelMembership(userId) {
  if (isOwner(userId) || isPremium(userId)) return true;

  // Support multiple usernames separated by comma in config (eg: "@g1,@g2")
  const groupList = (VERIFICATION_GROUP_USERNAME || '').toString().split(',').map(s => s.trim()).filter(Boolean);
  const channelList = (VERIFICATION_CHANNEL_USERNAME || '').toString().split(',').map(s => s.trim()).filter(Boolean);

  // If config provides no entries, fallback to false (locked)
  if (groupList.length === 0 || channelList.length === 0) {
    console.warn('⚠️ VERIFICATION_GROUP_USERNAME or VERIFICATION_CHANNEL_USERNAME not configured properly.');
  }

  try {
    // Helper to check single chat membership via getChatMember
    const checkOne = async (chatIdent) => {
      if (!chatIdent) return false;
      const chatId = chatIdent.startsWith('@') ? chatIdent : `@${chatIdent}`;
      try {
        const member = await bot.telegram.getChatMember(chatId, userId);
        return member && ['member', 'administrator', 'creator'].includes(member.status);
      } catch (err) {
        // If bot is not admin or chat not found, treat as not member (but don't crash)
        return false;
      }
    };

    // Check all required groups and channels; require user to be member in ALL
    const groupChecks = await Promise.all(groupList.map(g => checkOne(g)));
    const channelChecks = await Promise.all(channelList.map(c => checkOne(c)));

    const inAllGroups = groupChecks.length > 0 ? groupChecks.every(Boolean) : false;
    const inAllChannels = channelChecks.length > 0 ? channelChecks.every(Boolean) : false;

    return inAllGroups && inAllChannels;
  } catch (error) {
    console.warn(`⚠️ Gagal cek keanggotaan untuk user ${userId}. Error: ${error?.message || error}`);
    return false;
  }
}

// Sinkronisasi akses user: jika user sudah keluar dari salah satu channel/group wajib,
// hapus dari allowedIds dan simpan DB.
async function syncUserAccess(userId, ctx = null) {
  const uidStr = userId.toString();
  try {
    const stillMember = await checkGroupAndChannelMembership(userId);
    if (!stillMember && allowedIds.includes(uidStr)) {
      // Hapus akses
      allowedIds = allowedIds.filter(id => id !== uidStr);
      saveAllowed();
      try {
        if (ctx && ctx.telegram) {
          await ctx.telegram.sendMessage(userId, '<blockquote>⚠️ Akses Anda dicabut karena Anda belum bergabung ke semua grup/channel yang diwajibkan.</blockquote>', { parse_mode: 'HTML' });
        }
      } catch (e) {
        // ignore send errors
      }
      return false;
    }
    return stillMember;
  } catch (e) {
    console.warn('Gagal sinkronisasi akses untuk user', userId, e.message || e);
    return false;
  }
}

// Fungsi untuk kirim email via API Vercel
async function sendViaAPI(emailData, sender_user, sender_pass) {
  try {
    const requestBody = { 
        ...emailData, 
        sender_user: sender_user,
        sender_pass: sender_pass
    };

    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY
      },
      body: JSON.stringify(requestBody)
    });

    const result = await response.json();
    
    if (!response.ok) {
      throw new Error(result.message || `HTTP error! status: ${response.status}`);
    }
    
    return result;
  } catch (error) {
    console.error('❌ Error API Vercel:', error);
    throw new Error(`Gagal terhubung ke server: ${error.message}`);
  }
}

// Dapatkan MT texts
function getMtTexts() {
  const mt = readDb(MT_FILE);
  return Array.isArray(mt) ? mt : [];
}

// Dapatkan MT text by ID
function getMtTextById(id) {
  const mtTexts = getMtTexts();
  return mtTexts.find(mt => mt.id === id);
}

// Dapatkan active MT
function getActiveMt() {
  const settings = readDb(SETTINGS_DB);
  const activeId = settings.active_mt_id || 0;
  return getMtTextById(activeId);
}

// ===================== AUTO BACKUP LOGIC =====================

async function createBackupZip(isStartBackup = false) {
  const date = new Date().toISOString().replace(/:/g, '-').replace(/\./g, '_');
  const backupFolder = path.join(__dirname, 'backups');
  if (!fs.existsSync(backupFolder)) fs.mkdirSync(backupFolder);

  const fileName = `backup_${date}.zip`;
  const filePath = path.join(backupFolder, fileName);
  const output = fs.createWriteStream(filePath);
  const archive = archiver('zip', { zlib: { level: 9 } });

  fs.writeFileSync(LAST_BACKUP_FILE, Date.now().toString());
  lastBackupTimestamp = Date.now();
  
  return new Promise((resolve, reject) => {
    output.on('close', async () => {
      let success = true;
      try {
          const captionText = isStartBackup 
              ? `✅ **𝙱𝙰𝙲𝙺𝚄𝙿 𝙿𝙴𝚁 /𝚂𝚃𝙰𝚁𝚃 𝙱𝙴𝚁𝙷𝙰𝚂𝙸𝙻**\n\n📅 𝚆𝚊𝚔𝚝𝚞: ${getWIBTime()}`
              : `✅ **𝙱𝙰𝙲𝙺𝚄𝙿 𝙾𝚃𝙾𝙼𝙰𝚃𝙸𝚂 𝙱𝙴𝚁𝙷𝙰𝚂𝙸𝙻**\n\n📅 𝚆𝚊𝚔𝚝𝚞: ${getWIBTime()}`;
          await bot.telegram.sendDocument(OWNER_ID, { source: filePath }, { 
            caption: captionText,
            parse_mode: 'HTML'
          });
          
          console.log(`✅ Backup sent to owner for type: ${isStartBackup ? 'START' : 'CRON'}.`);
          
      } catch (e) {
          console.error(`❌ Gagal kirim backup ke owner (${isStartBackup ? 'START' : 'CRON'}):`, e.message);
          success = false;
      } finally {
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            console.log('🗑️ Backup file deleted locally.');
          }
      }
      resolve(success);
    });
    
    archive.on('error', (err) => reject(err));

    archive.pipe(output);

    DB_FILES.forEach(file => {
      const fullPath = path.join(DATABASE_DIR, file);
      if (fs.existsSync(fullPath)) {
        archive.file(fullPath, { name: file });
      } else {
        console.warn(`File DB tidak ditemukan: ${file}`);
      }
    });

    archive.finalize();
  });
}

async function startAutomaticBackup() {
  console.log(`⏱️ Automatic Backup Scheduled: Every ${BACKUP_INTERVAL_HOURS} hours`);
  
  cron.schedule(`0 */${BACKUP_INTERVAL_HOURS} * * *`, async () => {
    console.log('🔄 Starting scheduled backup...');
    try {
      await createBackupZip(false);
    } catch (error) {
      console.error('❌ Gagal melakukan backup otomatis:', error);
      try {
        await bot.telegram.sendMessage(OWNER_ID, `<blockquote>❌ <b>BACKUP GAGAL</b>\n\n🚨 Error: <code>${error.message}</code></blockquote>`, { parse_mode: 'HTML' });
      } catch (e) { /* ignore */ }
    }
  });
}

// ===================== COMMAND /FIX (FITUR UTAMA) =====================

bot.command('fix', async (ctx) => {
  const userId = ctx.message.from.id;
  const userIdStr = userId.toString();
  const username = ctx.message.from.username || ctx.message.from.first_name;

  if (!isOwner(userId) && !isPremium(userId)) {
      const lastUsed = userCooldowns.get(userId);
      if (lastUsed) {
          const now = Date.now();
          const remainingTime = lastUsed + FIX_COOLDOWN - now;

          if (remainingTime > 0) {
              const minutes = Math.ceil(remainingTime / 60000);
              return ctx.reply(
                  `<blockquote>⏳ <b>COOLDOWN AKTIF</b>\n\nMohon tunggu <b>${minutes} menit</b> lagi sebelum menggunakan perintah /fix kembali.</blockquote>`, 
                  { parse_mode: 'HTML' }
              );
          }
      }
  }

  if (!isOwner(userId) && !isPremium(userId) && !(await checkGroupAndChannelMembership(userId))) {
    return ctx.reply(`<blockquote>🚫 <b>Kamu belum join semua tempat wajib!</b>\n📢 Channel: <a href="https://t.me/${VERIFICATION_CHANNEL_USERNAME.replace('@', '')}">${VERIFICATION_CHANNEL_USERNAME}</a>\n👥 Group: <a href="https://t.me/${VERIFICATION_GROUP_USERNAME.replace('@', '')}">${VERIFICATION_GROUP_USERNAME}</a></blockquote>`,
        { parse_mode: 'HTML', 
          reply_markup: buildVerificationKeyboard()
        });
  }
  
  const messageText = ctx.message.text;
  const args = messageText.replace('/fix', '').trim().split(/\s+/);
  
  if (args.length === 0 || !args[0]) {
    return ctx.reply('<blockquote>❌ Format salah. Format: <code>/fix &lt;nomor_whatsapp&gt;</code>\n\n📝 Contoh: <code>/fix 628123456789</code></blockquote>', { parse_mode: 'HTML' });
  }

  let number = args[0].replace(/[^0-9+]/g, '');

  if (number.startsWith('+')) {
    number = number.substring(1);
  }
  else if (number.startsWith('08')) {
    number = '62' + number.substring(1);
  }
  else if (number.startsWith('62')) {
    // Pass (sudah benar)
  }
  else if (number.startsWith('8') && number.length >= 10) { 
    number = '62' + number;
  }
  else {
     // Trust User Input
  }

  if (number.length < 7 || number.length > 15) {
    return ctx.reply('<blockquote>❌ Format nomor tidak valid (7-15 digit).</blockquote>', { parse_mode: 'HTML' });
  }

  const refs = loadRefs();
  if (!refs[userIdStr]) {
    refs[userIdStr] = { invited: [], bonusChecks: 0, totalInvited: 0 }; 
  }
  const refUser = refs[userIdStr];
  const currentLimit = refUser.bonusChecks || 0;
  
  
  if (!isOwner(userId) && !isPremium(userId) && currentLimit <= 0) {
    const referralLink = `https://t.me/${ctx.botInfo.username}?start=ref${userId}`;
    
    return ctx.reply(
        `<blockquote>❌ <b>Limit /fix</b> Anda (${currentLimit}x).\n\n` +
        `Undang ${REFERRAL_COUNT_NEEDED} teman Anda untuk mendapatkan <b>+${REFERRAL_BONUS_FIX}</b> limit!\n` +
        `\n🔗 <b>Link Referral Anda:</b>\n` +
        `<code>${referralLink}</code>\n` +
        `</blockquote>`, 
        { 
            parse_mode: 'HTML', 
            disable_web_page_preview: true 
        }
    );
  }

  const activeTemplate = getActiveMt();
  if (!activeTemplate) {
    await ctx.reply('<blockquote>❌ Tidak ada template banding yang aktif. Silakan hubungi owner.</blockquote>', { parse_mode: 'HTML' });
    await sendOwnerError(ctx, new Error('Tidak ada MT aktif saat /fix'), 'MT Not Found');
    return;
  }

  const senderAccount = getNextSender();
  if (!senderAccount) {
    return ctx.reply('<blockquote>❌ Tidak ada akun Gmail pengirim yang terdaftar. Silakan tambahkan akun dengan /addgmail.</blockquote>', { parse_mode: 'HTML' });
  }

  try {
    const body = activeTemplate.body.replace(/{nomor}/g, number);
    
    const emailData = {
      to_email: activeTemplate.to_email, subject: activeTemplate.subject, body: body,
      number: number, user_id: userId.toString(), username: username
    };

    const apiResult = await sendViaAPI(
        emailData, 
        senderAccount.user,
        senderAccount.pass
    ); 
    
    if (!isOwner(userId) && !isPremium(userId)) {
      if (currentLimit > 0) {
        refUser.bonusChecks -= 1;
        saveRefs(refs);
      }
    }

    saveHistory({
      user_id: userId,
      username: username,
      command: `/fix ${number}`,
      number_fixed: number.replace('+', ''),
      email_used: senderAccount.user,
      details: `Berhasil mengirim banding MT ID ${activeTemplate.id} ke ${activeTemplate.to_email} via API (Sender: ${senderAccount.user})`
    });

    const isFreeUser = !isOwner(userId) && !isPremium(userId);
    const limitAfterFix = isFreeUser && currentLimit > 0 ? (currentLimit - 1) : currentLimit;
    
    await ctx.reply(
      `<blockquote>𝙰𝙿𝙿𝙴𝙰𝙻 𝚂𝙴𝙽𝚃 𝚂𝚄𝙲𝙲𝙴𝚂𝚂𝙵𝚄𝙻𝙻𝚈\n` +
      `𝚃𝙰𝚁𝙶𝙴𝚃: <code>${number}</code>\n\n` +
      `𝚂𝙴𝙽𝙳𝙴𝚁 𝙸𝙳: <code>${senderAccount.id}</code>\n` +
      `𝚃𝙾 𝙼𝙰𝙸𝙻: ${activeTemplate.to_email}\n` +
      `𝚂𝚄𝙱𝙹𝙴𝙲𝚃: ${activeTemplate.subject}\n` +
      `𝙼𝙴𝚃𝙷𝙾𝙳: 𝙰𝙿𝙸 𝚅𝙴𝚁𝙲𝙴𝙻\n` +
      `𝙻𝙸𝙼𝙸𝚃: ${isFreeUser ? limitAfterFix + 'x' : '∞'}\n\n` +
      `𝚂𝚃𝙰𝚃𝚄𝚂: ${apiResult.message || 'Sent!'}</blockquote>`,
      { parse_mode: 'HTML' }
    );

    userCooldowns.set(userId, Date.now());
  } catch (error) {
    console.error('❌ Error mengirim banding via API:', error);
    
    saveHistory({
      user_id: userId,
      username: username,
      command: `/fix ${number}`,
      number_fixed: number.replace('+', ''),
      email_used: senderAccount ? senderAccount.user : 'Unknown',
      details: `Gagal mengirim banding: ${error.message}`
    });
    
    await sendOwnerError(ctx, error, 'API Vercel Error');

    const senderId = senderAccount ? senderAccount.id : '𝙽/𝙰';

    await ctx.reply(
      `<blockquote>❌ 𝙰𝙿𝙿𝙴𝙰𝙻 𝚂𝙴𝙽𝙳𝙸𝙽𝙶 𝙵𝙰𝙸𝙻𝙴𝙳\n` +
      `𝚃𝙰𝚁𝙶𝙴𝚃: <code>${number}</code>\n\n` +
      `𝚂𝙴𝙽𝙳𝙴𝚁 𝙸𝙳: <code>${senderId}</code>\n` +
      `𝙴𝚁𝚁𝙾𝚁: ${error.message}\n\n` +
      `𝙿𝙻𝙴𝙰𝚂𝙴 𝙲𝙷𝙴𝙲𝙺 𝚈𝙾𝚄𝚁 𝙸𝙽𝙿𝚄𝚃 𝙾𝚁 𝙲𝙾𝙽𝚃𝙰𝙲𝚃 𝙰𝙳𝙼𝙸𝙽.</blockquote>`, 
      { parse_mode: 'HTML' }
    );
  }
});

// ===================== COMMAND /INFO =====================

bot.command('info', async (ctx) => {
  const userId = ctx.message.from.id.toString();
  const user = ctx.message.from;
  
  const refs = loadRefs();
  if (!refs[userId]) {
    refs[userId] = { invited: [], bonusChecks: 0, totalInvited: 0 };
    saveRefs(refs);
  }
  const refUser = refs[userId];
  
  const referralLink = `https://t.me/${ctx.botInfo.username}?start=ref${userId}`;
  const referredCount = Array.isArray(refUser.invited) ? refUser.invited.length : 0;
  
  const ownerData = roleData.owners.find(o => o.id === userId && !isExpired(o.expireAt));
  const premiumData = roleData.premiums.find(p => p.id === userId && !isExpired(p.expireAt));

  const ownerStatus = ownerData ? `OWNER (${formatDurationText(ownerData.expireAt)})` : "NON OWNER";
  const premiumStatus = premiumData ? `PREMIUM (${formatDurationText(premiumData.expireAt)})` : "NON PREMIUM";

  const userInfo = 
    `<blockquote>📊 <b>𝙄𝙉𝙁𝙊𝙍𝙈𝘼𝙎𝙄 𝘼𝙆𝙐𝙉 𝙁𝙄𝙓 𝘼𝙋𝙄</b>\n━━━━━━━━━━━━━━━━━━\n` +
    `<b>Nama:</b> ${user.first_name || 'N/A'}\n` +
    `<b>ID:</b> <code>${user.id}</code>\n` +
    `<b>Username:</b> @${user.username || 'Tidak ada'}\n` +
    `────────────────────\n` +
    `<b>Status Owner:</b> ${ownerStatus}\n` +
    `<b>Status Premium:</b> ${premiumStatus}\n` +
    `<b>Limit Fix:</b> ${isOwner(userId) || isPremium(userId) ? '∞' : refUser.bonusChecks + 'x'}\n` +
    `🤝 <b>Total Undangan:</b> ${referredCount} orang\n` +
    `────────────────────\n` +
    `🔗 <b>Link Undanganmu:</b> <code>${referralLink}</code>\n` +
    `💡 <i>Undang ${REFERRAL_COUNT_NEEDED} teman untuk menambah ${REFERRAL_BONUS_FIX}x limit!</i>` +
    `</blockquote>`;

  await ctx.reply(userInfo, { 
    parse_mode: 'HTML',
    reply_to_message_id: ctx.message.message_id,
    disable_web_page_preview: true,
  });
});

// ===================== MENU SYSTEM =====================

function getMainMenuMarkup(userId) {
  const isOwnerStatus = isOwner(userId);
  const isAdminStatus = isAdmin(userId);

  const keyboard = [];

  if (isOwnerStatus || isAdminStatus) {
    keyboard.push([{ text: '𝑂𝑊𝑁𝐸𝑅/𝐴𝐷𝑀𝐼𝑁 𝑀𝐸𝑁𝑈', callback_data: 'owner_menu' }]);
  }

  keyboard.push([{ text: '𝐹𝐼𝑋 𝑀𝐸𝑁𝑈', callback_data: 'menu_fix' }]);
  keyboard.push([{ text: '𝑀𝐸𝑁𝑈 𝑀𝑂𝑅𝐸', callback_data: 'menu_more' }]);
  keyboard.push([{ text: '𝐶𝑂𝑁𝑇𝐴𝐶𝑇 𝑂𝑊𝑁', url: USERNAME_OWNER.replace('@', 'https://t.me/') }]);

  return { inline_keyboard: [keyboard.slice(0, 2), keyboard.slice(2, 3), keyboard.slice(3, 4)].flat() };
}

async function sendFullStartMenu(ctx, sendAudio = true) {
    const userId = ctx.from.id;
    const imagePath = path.join(DATABASE_DIR, START_IMAGE_FILE);
    const audioPath = path.join(DATABASE_DIR, START_AUDIO_FILE);
    
    const text = `<blockquote>𝐊𝐎𝐍𝐍𝐈𝐂𝐇𝐈𝐖𝐀、兄弟 @${ctx.from.username || 'User'}. 𝐖𝐇𝐀𝐓𝐒𝐀𝐏𝐏 レッドフラグ修正𝐁𝐎𝐓です。
𝐖𝐇𝐀𝐓𝐒𝐀𝐏𝐏のレッドフラグログイン問題を解決するために設計されています。
この𝐁𝐎𝐓を使用すると、𝐖𝐇𝐀𝐓𝐒𝐀𝐏𝐏は通常の状態に復元されます。
    
╔─═⊱(ボット情報)｜𝐘𝐔𝐊𝐀𝐀𝐎𝐅𝐅𝐂𝐈𝐀𝐋✞ ─═⬣
║ 𝐍𝐀𝐌𝐄 : 𝐖𝐇𝐀𝐓𝐒𝐀𝐏𝐏 赤修復 𝐁𝐎𝐓
║ 𝐈𝐃 : <code>${userId}</code>
║ 𝐔𝐒𝐄𝐑 : @${ctx.from.username || 'N/A'}
║ 𝐃𝐄𝐕 : ${USERNAME_OWNER}
║ 𝐎𝐍𝐋𝐈𝐍𝐄 : ${getUptime()}
╚━═━═━═━═━═━═━═━═━═━═⪼
</blockquote>`;

    const replyOptions = {
        parse_mode: 'HTML',
        reply_markup: getMainMenuMarkup(userId)
    };

    try {
        if (fs.existsSync(imagePath)) {
            await ctx.replyWithPhoto({ source: imagePath }, { caption: text, ...replyOptions });
        } else {
            await ctx.reply(text, replyOptions);
        }
        
        if (sendAudio && fs.existsSync(audioPath)) {
            await ctx.replyWithAudio(
                { source: audioPath },
                {
                    title: '✞ 𝐁𝐎𝐓𝐒 𝐅𝐈𝐗 𝐌𝐄𝐑𝐀𝐇 — 𝐎𝐍 ✞',
                    performer: '✞ you know Yuka? ✞',
                    caption: 'Yes, Im here,baby',
                }
            );
        }
    } catch (error) {
        console.error('Error saat mengirim full start menu:', error);
        await ctx.reply('<blockquote>❌ Gagal menampilkan menu dengan media. Silakan coba lagi.</blockquote>', { parse_mode: 'HTML' });
        await sendOwnerError(ctx, error, 'Send Full Menu Error');
    }
}

// Handler /start
bot.command('start', async (ctx) => {
  const userId = ctx.message.from.id;
  const userIdStr = userId.toString();
  const username = ctx.message.from.username || ctx.message.from.first_name;

  createUserIfNotExist(userId, username);

  const now = Date.now();
  const oneHour = BACKUP_COOLDOWN_START_HOURS * 60 * 60 * 1000;
  if (now - lastBackupTimestamp > oneHour) {
      try {
          await createBackupZip(true);
      } catch (e) {
          console.error("❌ Gagal backup per /start:", e.message);
      }
  }
  
  const messageText = ctx.message.text;
  const match = messageText.match(/\/start ref(\d+)/);
  if (match) {
    const referrerId = parseInt(match[1]);
    await processReferral(ctx, referrerId.toString(), userIdStr);
  }

  const isMember = await checkGroupAndChannelMembership(userId);
  
  if (isOwner(userId) || isPremium(userId) || isMember) {
      await checkAndGrantReferralBonus(ctx, userId); 
      await sendFullStartMenu(ctx, true);
       } else {
      const imagePath = path.join(DATABASE_DIR, START_IMAGE_FILE); 

      // Kirim gambar (caption ringkas) lalu kirim tombol terpisah agar inlineKeyboard selalu tampil
      await ctx.replyWithPhoto({ source: imagePath }, {
        caption: `<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐁𝐎𝐓𝐬 Fix Merah X CheckBio\n\n` +
                 `⛧ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐒𝐭𝐚𝐭𝐮𝐬 : 𝐋𝐎𝐂𝐊𝐄𝐃</blockquote>`,
        parse_mode: 'HTML'
      });

      // Teks lengkap + tombol VERIFY/JOIN terpisah
      const keyboard = buildVerificationKeyboard();

      return ctx.reply(`<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐁𝐎𝐓𝐬 Fix Merah X CheckBio

    ⛧ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐒𝐭𝐚𝐭𝐮𝐬 : 𝐋𝐎𝐂𝐊𝐄𝐃

    𝐘𝐨𝐮 𝐡𝐚𝐯𝐞𝐧'𝐭 𝐠𝐨𝐭 𝐚𝐜𝐜𝐞𝐬𝐬 𝐲𝐞𝐭.

    𝐓𝐨 𝐜𝐨𝐧𝐭𝐢𝐧𝐮𝐞 𝐮𝐬𝐢𝐧𝐠 𝐭𝐡𝐢𝐬 𝐛𝐨𝐭,
    𝐩𝐥𝐞𝐚𝐬𝐞 𝐜𝐨𝐦𝐩𝐥𝐞𝐭𝐞 𝐭𝐡𝐞 𝐫𝐞𝐪𝐮𝐢𝐫𝐞𝐦𝐞𝐧𝐭𝐬:

    ✞ 𝐉𝐨𝐢𝐧 𝐭𝐡𝐞 𝐨𝐟𝐟𝐢𝐜𝐢𝐚𝐥 𝐜𝐡𝐚𝐧𝐧𝐞𝐥 & 𝐠𝐫𝐨𝐮𝐩
    ✞ 𝐈𝐧𝐯𝐢𝐭𝐞 𝐟𝐫𝐢𝐞𝐧𝐝𝐬 𝐯𝐢𝐚 𝐫𝐞𝐟𝐞𝐫𝐫𝐚𝐥

    ✔ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐰𝐢𝐥𝐥 𝐛𝐞 𝐫𝐞𝐬𝐭𝐨𝐫𝐞𝐝
       𝐚𝐟𝐭𝐞𝐫 𝐚𝐥𝐥 𝐫𝐞𝐪𝐮𝐢𝐫𝐞𝐦𝐞𝐧𝐭𝐬 𝐚𝐫𝐞 𝐜𝐨𝐦𝐩𝐥𝐞𝐭𝐞𝐝.

    — ✞ YukaaOfficial.t.metampian</blockquote>`, { parse_mode: 'HTML', reply_markup: keyboard });
  }
});

async function sendSecondaryMenu(ctx, text, keyboard) {
    const imagePath = path.join(DATABASE_DIR, SECONDARY_IMAGE_FILE);
    const chatId = ctx.chat.id;
    const messageId = ctx.callbackQuery.message.message_id;

    try {
        await ctx.telegram.deleteMessage(chatId, messageId);
    } catch (e) {
        console.warn('Gagal menghapus pesan lama (mungkin sudah terhapus):', e.message);
    }
    
    try {
        if (fs.existsSync(imagePath)) {
             await ctx.telegram.sendPhoto(chatId, { source: imagePath }, { 
                caption: text, 
                parse_mode: 'HTML',
                reply_markup: { inline_keyboard: keyboard }
             });
        } else {
             await ctx.telegram.sendMessage(chatId, text, { 
                parse_mode: 'HTML',
                reply_markup: { inline_keyboard: keyboard }
             });
        }
    } catch (e) {
        console.error('Gagal mengirim menu sekunder:', e.message);
        await ctx.reply('<blockquote>❌ Gagal menampilkan menu. Silakan ketik /start lagi.</blockquote>', { parse_mode: 'HTML' });
    }
}

// Handler Callback Query untuk menu
bot.on('callback_query', async (ctx) => {
  const userId = ctx.from.id;
  const userIdStr = userId.toString();
  const data = ctx.callbackQuery.data;
  await ctx.answerCbQuery();
  
  const backToStartButton = [{ text: '𝐵𝐴𝐶𝐾', callback_data: 'back_to_start' }];
  
  // Handle verify button click
  if (data === 'verify_now') {
    try {
      const isMember = await checkGroupAndChannelMembership(userId);
      if (isMember) {
        if (!allowedIds.includes(userIdStr)) {
          allowedIds.push(userIdStr);
          saveAllowed();
        }
        try { await ctx.deleteMessage(); } catch (e) {}
        await ctx.reply('<blockquote>✅ Verifikasi berhasil! Akses Anda telah dipulihkan.</blockquote>', { parse_mode: 'HTML' });
        await checkAndGrantReferralBonus(ctx, userId);
        return await sendFullStartMenu(ctx, false);
      } else {
        const imagePath = path.join(DATABASE_DIR, START_IMAGE_FILE);
        await ctx.replyWithPhoto({ source: imagePath }, { caption: `<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐋𝐎𝐂𝐊𝐄𝐃</blockquote>`, parse_mode: 'HTML' });
        const keyboard = buildVerificationKeyboard();
        return ctx.reply(`<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐁𝐎𝐓𝐬 Fix Merah X CheckBio

      ⛧ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐒𝐭𝐚𝐭𝐮𝐬 : 𝐋𝐎𝐂𝐊𝐄𝐃

      𝐘𝐨𝐮 𝐡𝐚𝐯𝐞𝐧'𝐭 𝐠𝐨𝐭 𝐚𝐜𝐜𝐞𝐬𝐬 𝐲𝐞𝐭.

      𝐓𝐨 𝐜𝐨𝐧𝐭𝐢𝐧𝐮𝐞 𝐮𝐬𝐢𝐧𝐠 𝐭𝐡𝐢𝐬 𝐛𝐨𝐭,\n\n`+
          `✞ 𝐉𝐨𝐢𝐧 𝐭𝐡𝐞 𝐨𝐟𝐟𝐢𝐜𝐢𝐚𝐥 𝐜𝐡𝐚𝐧𝐧𝐞𝐥 & 𝐠𝐫𝐨𝐮𝐩\n✞ 𝐈𝐧𝐯𝐢𝐭𝐞 𝐟𝐫𝐢𝐞𝐧𝐝𝐬 𝐯𝐢𝐚 𝐫𝐞𝐟𝐞𝐫𝐫𝐚𝐥\n\n`+
          `✔ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐰𝐢𝐥𝐥 𝐛𝐞 𝐫𝐞𝐬𝐭𝐨𝐫𝐞𝐝\n   𝐚𝐟𝐭𝐞𝐫 𝐚𝐥𝐥 𝐫𝐞𝐪𝐮𝐢𝐫𝐞𝐦𝐞𝐧𝐭𝐬 𝐚𝐫𝐞 𝐜𝐨𝐦𝐩𝐥𝐞𝐭𝐞𝐝.\n\n`+
          `— ✞ YukaaOfficial.t.metampian</blockquote>`, { parse_mode: 'HTML', reply_markup: keyboard });
      }
    } catch (e) {
      console.error('Error saat verify_now:', e);
      return ctx.answerCbQuery('Terjadi kesalahan saat verifikasi. Coba lagi.');
    }
  }
  
  if (data === 'back_to_start') {
      const isMember = await checkGroupAndChannelMembership(userId);
      const chatId = ctx.chat.id;
      
      if (isOwner(userId) || isPremium(userId) || isMember) {
          await checkAndGrantReferralBonus(ctx, userId); 

          try {
              await ctx.deleteMessage();
          } catch (e) {
              console.warn('Gagal menghapus pesan lama (back_to_start):', e.message);
          }
          await sendFullStartMenu(ctx, false);
          return;
           } else {
      const imagePath = path.join(DATABASE_DIR, START_IMAGE_FILE); 

      await ctx.replyWithPhoto({ source: imagePath }, { caption: `<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐋𝐎𝐂𝐊𝐄𝐃</blockquote>`, parse_mode: 'HTML' });
      const keyboard2 = buildVerificationKeyboard();
      return ctx.reply(`<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 ┃ 𝐁𝐎𝐓𝐬 Fix Merah X CheckBio

    ⛧ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐒𝐭𝐚𝐭𝐮𝐬 : 𝐋𝐎𝐂𝐊𝐄𝐃

    𝐘𝐨𝐮 𝐡𝐚𝐯𝐞𝐧'𝐭 𝐠𝐨𝐭 𝐚𝐜𝐜𝐞𝐬𝐬 𝐲𝐞𝐭.

    𝐓𝐨 𝐜𝐨𝐧𝐭𝐢𝐧𝐮𝐞 𝐮𝐬𝐢𝐧𝐠 𝐭𝐡𝐢𝐬 𝐛𝐨𝐭,\n\n`+
          `✞ 𝐉𝐨𝐢𝐧 𝐭𝐡𝐞 𝐨𝐟𝐟𝐢𝐜𝐢𝐚𝐥 𝐜𝐡𝐚𝐧𝐧𝐞𝐥 & 𝐠𝐫𝐨𝐮𝐩\n✞ 𝐈𝐧𝐯𝐢𝐭𝐞 𝐟𝐫𝐢𝐞𝐧𝐝𝐬 𝐯𝐢𝐚 𝐫𝐞𝐟𝐞𝐫𝐫𝐚𝐥\n\n`+
          `✔ 𝐀𝐜𝐜𝐞𝐬𝐬 𝐰𝐢𝐥𝐥 𝐛𝐞 𝐫𝐞𝐬𝐭𝐨𝐫𝐞𝐝\n   𝐚𝐟𝐭𝐞𝐫 𝐚𝐥𝐥 𝐫𝐞𝐪𝐮𝐢𝐫𝐞𝐦𝐞𝐧𝐭𝐬 𝐚𝐫𝐞 𝐜𝐨𝐦𝐩𝐥𝐞𝐭𝐞𝐝.\n\n`+
          `— ✞ YukaaOfficial.t.metampian</blockquote>`, { parse_mode: 'HTML', reply_markup: keyboard2 });
    }
  }

// Listener perubahan keanggotaan (realtime) untuk menghapus akses ketika user keluar/kick
bot.on('chat_member', async (ctx) => {
  try {
    const update = ctx.update.chat_member;
    if (!update) return;

    const chat = update.chat || ctx.chat || {};
    const chatUsername = (chat.username || '').toString();

    const user = (update.new_chat_member && update.new_chat_member.user) || (update.old_chat_member && update.old_chat_member.user);
    const status = (update.new_chat_member && update.new_chat_member.status) || (update.old_chat_member && update.old_chat_member.status);
    if (!user || !status) return;

    if (['left', 'kicked'].includes(status)) {
      const uid = user.id.toString();
      if (allowedIds.includes(uid)) {
        // Jika chat yang berubah merupakan salah satu verification chats, hapus akses
        const groupList = (VERIFICATION_GROUP_USERNAME || '').toString().split(',').map(s => s.replace('@','').trim()).filter(Boolean);
        const channelList = (VERIFICATION_CHANNEL_USERNAME || '').toString().split(',').map(s => s.replace('@','').trim()).filter(Boolean);
        const shortChat = chatUsername.replace('@','');
        if (groupList.includes(shortChat) || channelList.includes(shortChat)) {
          allowedIds = allowedIds.filter(id => id !== uid);
          saveAllowed();
          try { await ctx.telegram.sendMessage(uid, '<blockquote>⚠️ Akses dicabut karena Anda keluar atau dikeluarkan dari salah satu grup/channel wajib.</blockquote>', { parse_mode: 'HTML' }); } catch (e) {}
        }
      }
    }
  } catch (e) {
    console.warn('chat_member handler error:', e.message || e);
  }
});

  const isOwnerStatus = isOwner(userId);
  const isAdminStatus = isAdmin(userId);

  if (!isOwnerStatus && !isPremium(userId) && !(await checkGroupAndChannelMembership(userId))) {
      return ctx.answerCbQuery('Akses dibatasi. Silakan gabung ke channel dan grup wajib.');
  }
  
  let text = '';
  let keyboard = [];

  switch (data) {
    case 'menu_fix':
      const refs = loadRefs();
      if (!refs[userIdStr]) {
        refs[userIdStr] = { invited: [], bonusChecks: 0, totalInvited: 0 };
        saveRefs(refs);
      }
      const refUser = refs[userIdStr];
      
      text = `<blockquote>╔─═⊱ ⟦ 𝐌𝐄𝐍𝐔 𝐅𝐈𝐗 ⟧ ─═⬣
║⁀➴ /info
║╰┈➤ 𝐈𝐍𝐅𝐎 𝐋𝐈𝐌𝐈𝐓 & 𝐑𝐄𝐅𝐄𝐑𝐀𝐋
║⁀➴ /fix 628xxxxxxxx
║╰┈➤ 𝐒𝐄𝐍𝐃 𝐁𝐀𝐍𝐃𝐈𝐍𝐆 𝐕𝐈𝐀 𝐀𝐏𝐈
╚━═━═━═━═━═━═━═━═━═━═⪼
\nLimit Anda: ${isOwner(userId) || isPremium(userId) ? '∞' : (refUser.bonusChecks || 0) + 'x'}</blockquote>`;
      keyboard.push(backToStartButton);
      break;

    case 'menu_more':
      text = `<blockquote>╔─═⊱ ⟦ 𝐌𝐄𝐍𝐔 𝐌𝐎𝐑𝐄 ⟧ ─═⬣
║⁀➴ /tourl
║╰┈➤ 𝐌𝐄𝐃𝐈𝐀 𝐓𝐎 𝐔𝐑𝐋
║⁀➴ /cekbio
║╰┈➤ 𝐂𝐄𝐊 𝐁𝐈𝐎 𝐍𝐎𝐌𝐎𝐑
║⁀➴ /ceknomorterdaftar
║╰┈➤ 𝐂𝐄𝐊 𝐍𝐎𝐌𝐎𝐑 𝐓𝐄𝐑𝐃𝐀𝐅𝐓𝐀𝐑
║⁀➴ /cekbiofile
║╰┈➤ 𝐂𝐄𝐊 𝐁𝐈𝐎 𝐃𝐀𝐑𝐈 𝐅𝐈𝐋𝐄
║⁀➴ /cekrange
║╰┈➤ 𝐂𝐄𝐊 𝐍𝐎𝐌𝐎𝐑 𝐑𝐀𝐍𝐆𝐄
║⁀➴ /cekrepe
║╰┈➤ 𝐂𝐄𝐊 𝐍𝐎𝐊𝐎𝐒 𝐑𝐄𝐏𝐄
╚━═━═━═━═━═━═━═━═━═━═⪼</blockquote>`;
      keyboard.push(backToStartButton);
      break;
      
    case 'owner_menu':
      if (!isOwnerStatus && !isAdminStatus) return;
      text = `<blockquote>╔─═⊱ ⟦ 𝐌𝐄𝐍𝐔 𝐎𝐖𝐍𝐄𝐑 / 𝐀𝐃𝐌𝐈𝐍 ⟧ ─═⬣
║ /bc
║╰┈➤ 𝐌𝐄𝐒𝐒𝐀𝐆𝐄 𝐓𝐎 𝐀𝐋𝐋 𝐁𝐎𝐓 𝐔𝐒𝐄𝐑𝐒 
║ /totaluser 
║╰┈➤ 𝐂𝐄𝐂𝐊 𝐓𝐎𝐓𝐀𝐋 𝐔𝐒𝐄𝐑🌺
║ /listprem 
║╰┈➤ 𝐋𝐈𝐒𝐓 𝐔𝐒𝐄𝐑 𝐏𝐑𝐄𝐌𝐈𝐔𝐌🌺
║ /addprem 
║╰┈➤ 𝐀𝐃𝐃 𝐀𝐊𝐒𝐄𝐒 𝐏𝐑𝐄𝐌𝐈𝐔𝐌🌺
║ /delprem 
║╰┈➤ 𝐃𝐄𝐋𝐄𝐓𝐄 𝐀𝐊𝐒𝐄𝐒 𝐏𝐑𝐄𝐌𝐈𝐔𝐌🌺
║ /listowner
║╰┈➤ 𝐋𝐈𝐒𝐓 𝐀𝐊𝐒𝐄𝐒 𝐎𝐖𝐍𝐄𝐑🌺
║ /addowner
║╰┈➤ 𝐀𝐃𝐃 𝐎𝐖𝐍𝐄𝐑🌺
║ /delowner 
║╰┈➤ 𝐃𝐄𝐋𝐄𝐓𝐄 𝐎𝐖𝐍𝐄𝐑🌺
║ /setmt 
║╰┈➤ 𝐓𝐀𝐌𝐁𝐀𝐇 𝐓𝐄𝐌𝐏𝐋𝐄𝐓𝐄🌺
║ /setactivemt 
║╰┈➤ 𝐒𝐖𝐈𝐓𝐂𝐇 𝐓𝐄𝐌𝐏𝐋𝐄𝐓𝐄🌺
║ /listmt 
║╰┈➤ 𝐋𝐈𝐒𝐓 𝐓𝐄𝐌𝐏𝐋𝐄𝐓𝐄🌺
║ /addgmail 
║╰┈➤ 𝐀𝐃𝐃 𝐆𝐌𝐀𝐈𝐋 𝐒𝐄𝐍𝐃𝐄𝐑🌺
║ /listgmail 
║╰┈➤ 𝐋𝐈𝐒𝐓 𝐆𝐌𝐀𝐈𝐋 𝐒𝐄𝐍𝐃𝐄𝐑🌺
║ /delgmail 
║╰┈➤ 𝐃𝐄𝐋𝐄𝐓𝐄 𝐆𝐌𝐀𝐈𝐋🌺
║ /getqr
║╰┈➤ 𝐆𝐄𝐓 𝐐𝐑 𝐂𝐎𝐃𝐄🌺
║ /getpairing
║╰┈➤ 𝐆𝐄𝐓 𝐏𝐀𝐈𝐑𝐈𝐍𝐆 𝐂𝐎𝐃𝐄🌺
║ /wastatus
║╰┈➤ 𝐂𝐇𝐄𝐂𝐊 𝐖𝐇𝐀𝐓𝐒𝐀𝐏𝐏 𝐒𝐓𝐀𝐓𝐔𝐒🌺
╚━═━═━═━═━═━═━═━═━═━═⪼</blockquote>`;
      keyboard.push(backToStartButton);
      break;
          
    default:
        return;
  }
  
  if (text) {
      await sendSecondaryMenu(ctx, text, keyboard);
  }
});

// ===================== COMMAND UTILITIES =====================

bot.command('totaluser', async (ctx) => {
  const userId = ctx.from.id.toString();
  if (!isOwner(userId)) return ctx.reply(`<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 𝐋𝐎𝐂𝐊𝐄𝐃 𝐇𝐀𝐍𝐘𝐀 𝐎𝐖𝐍𝐄𝐑 𝐀𝐔𝐓𝐇𝐎𝐑𝐈𝐙𝐄𝐃</blockquote>`, { parse_mode: "HTML" });

  try {
    const users = readDb(USER_DB);
    const total = Object.keys(users).length;
    return ctx.reply(`<blockquote><b>𝙏𝙤𝙩𝙖𝙡 𝙋𝙚𝙣𝙜𝙜𝙪𝙣𝙖 𝘽𝙤𝙩</b>\n\n👤 𝙅𝙪𝙢𝙡𝙖𝙝 𝙐𝙨𝙚𝙧: <b>${total}</b></blockquote>`, { parse_mode: 'HTML' });
  } catch (e) {
    console.error('Error totaluser:', e);
    await sendOwnerError(ctx, e, 'TotalUser Read Error');
    return ctx.reply('<blockquote>⚠️ Gagal menghitung total user. Database mungkin ʙᴇʀᴍᴀsᴀʟᴀʜ.</blockquote>', { parse_mode: 'HTML' });
  }
});

bot.command(['bc', 'broadcast'], async (ctx) => {
  const userId = ctx.from.id;
  if (!isOwner(userId)) return ctx.reply('<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 𝐋𝐎𝐂𝐊𝐄𝐃 𝐇𝐀𝐍𝐘𝐀 𝐎𝐖𝐍𝐄𝐑 𝐀𝐔𝐓𝐇𝐎𝐑𝐈𝐙𝐄𝐃</blockquote>', { parse_mode: 'HTML' });

  const users = readDb(USER_DB); 
  const userIds = Object.keys(users);
  const totalUsers = userIds.length;

  if (totalUsers === 0) return ctx.reply('⚠️ Belum ada user terdaftar di database (users.json kosong).');

  let msgType = '';
  let msgContent = null; 

  if (ctx.message.reply_to_message) {
    msgType = 'reply';
    msgContent = ctx.message.reply_to_message.message_id;
  } else {
    const text = ctx.message.text.split(' ').slice(1).join(' ');
    if (!text) {
      return ctx.reply(
        '<blockquote>⚠️ <b>𝙁𝙤𝙧𝙢𝙖𝙩 𝙎𝙖𝙡𝙖𝙝!</b>\n\n' +
        '1. <b>Reply</b> sebuah pesan (foto/video/text) dengan <code>/bc</code>\n' +
        '2. Atau ketik: <code>/bc Pesan Anda Disini</code></blockquote>', 
        { parse_mode: 'HTML' }
      );
    }
    msgType = 'text';
    msgContent = text;
  }

  await ctx.reply(`<blockquote>🚀 <b>Memulai Broadcast...</b>\n\n👥 Target: ${totalUsers} User\n⏳ Estimasi: ${Math.ceil(totalUsers * 0.2)} detik\n\nMohon tunggu laporan selesai...</blockquote>`, { parse_mode: 'HTML' });

  let success = 0;
  let failed = 0;
  let blocked = 0;

  for (const id of userIds) {
    try {
      if (msgType === 'reply') {
        await bot.telegram.copyMessage(id, ctx.chat.id, msgContent);
      } else {
        await bot.telegram.sendMessage(id, msgContent);
      }
      success++;
    } catch (error) {
      failed++;
      if (error.response && error.response.error_code === 403) {
        blocked++;
      }
      console.log(`Gagal BC ke ${id}: ${error.message}`);
    }

    await sleep(100); 
  }

  const report = `<blockquote>✅ <b>𝘽𝙍𝙊𝘼𝘿𝘾𝘼𝙎𝙏 𝙎𝙐𝘾𝘾𝙀𝙎</b>\n\n` +
                 `𝚃𝚘𝚝𝚊𝚕 𝚃𝚊𝚛𝚐𝚎𝚝: ${totalUsers}\n` +
                 `𝙱𝚎𝚛𝚑𝚊𝚜𝚒𝚕: <b>${success}</b>\n` +
                 `𝙶𝚊𝚐𝚊𝚕: <b>${failed}</b> (Blokir: ${blocked})\n` +
                 `𝚆𝚊𝚔𝚝𝚞: ${getWIBTime()}</blockquote>`;

  await ctx.reply(report, { parse_mode: 'HTML' });
});

// ===================== ROLE MANAGEMENT =====================

bot.command('addprem', async (ctx) => {
  const fromId = ctx.from.id.toString();
  if (!isOwner(fromId)) return ctx.reply("<blockquote>✞ 𝐀𝐂𝐂𝐄𝐒𝐒 𝐋𝐎𝐂𝐊𝐄𝐃 𝐇𝐀𝐍𝐘𝐀 𝐎𝐖𝐍𝐄𝐑 𝐀𝐔𝐓𝐇𝐎𝐑𝐈𝐙𝐄𝐃!</blockquote>", {
    parse_mode: "HTML"
  });

  const args = ctx.message.text.split(" ").slice(1);
  const targetId = args[0];
  const durasi = args[1];

  if (!targetId || !durasi)
    return ctx.reply(
      "<blockquote>⚠️ ɢᴜɴᴀᴋᴀɴ ғᴏʀᴍᴀᴛ:\n<code>/addprem user_id durasi</code>\n\n🧩 Contoh:\n<code>/addprem 12345678 7d</code>\n<code>/addprem 12345678 p</code></blockquote>",
      { parse_mode: "HTML" }
    );
  
  if (isNaN(parseInt(targetId))) return ctx.reply("<blockquote>❌ ɪᴅ ᴛᴀʀɢᴇᴛ ʜᴀʀᴜs ʙᴇʀᴜᴘᴀ ᴀɴɢᴋᴀ.</blockquote>", { parse_mode: "HTML" });

  const expireAt = parseDuration(durasi);
  if (!expireAt) return ctx.reply(`<blockquote>⚠️ ᴅᴜʀᴀsɪ ᴛɪᴅᴀᴋ ᴠᴀʟɪᴅ! ɢᴜɴᴀᴋᴀɴ ᴅ/ᴡ/ᴍ/ᴘ.</blockquote>`, {
    parse_mode: "HTML"
  });

  roleData.premiums = roleData.premiums.filter(p => p.id !== targetId);
  roleData.premiums.push({ id: targetId, expireAt, startAt: Date.now() });
  saveRoles();

  const waktu = formatDurationText(expireAt);

  await ctx.reply(`<blockquote>✨ User <code>${targetId}</code> sekarang Premium selama <b>${waktu}</b>!</blockquote>`, { parse_mode: "HTML" });

  try {
    await ctx.telegram.sendMessage(
      targetId,
      `<blockquote>🎉 <b>𝐒𝐄𝐋𝐀𝐌𝐀𝐓!</b>\n
𝐀𝐍𝐃𝐀 𝐓𝐄𝐋𝐀𝐇 𝐌𝐄𝐍𝐉𝐀𝐃𝐈 <b>𝐏𝐑𝐄𝐌𝐈𝐔𝐌 𝐔𝐒𝐄𝐑</b>!\n\n
🕒 𝐖𝐀𝐊𝐓𝐔 𝐀𝐊𝐓𝐈𝐅: <b>${waktu}</b>\n\n
𝐒𝐄𝐋𝐀𝐌𝐀𝐓 𝐌𝐄𝐍𝐆𝐆𝐔𝐍𝐀𝐊𝐀𝐍 𝐋𝐀𝐘𝐀𝐍𝐀𝐍 𝐁𝐎𝐓 𝐊𝐀𝐌𝐈 🚀</blockquote>`,
      { parse_mode: "HTML" }
    );
  } catch {
    ctx.reply("⚠️ 𝐓𝐈𝐃𝐀𝐊 𝐁𝐈𝐒𝐀 𝐊𝐈𝐑𝐈𝐌 𝐏𝐄𝐒𝐀𝐍 𝐊𝐄 𝐔𝐒𝐄𝐑 (𝐌𝐔𝐍𝐆𝐊𝐈𝐍 𝐁𝐄𝐋𝐔𝐌 𝐒𝐓𝐀𝐑𝐓 𝐁𝐎𝐓).");
  }
});

bot.command("delprem", async (ctx) => {
  const fromId = ctx.from.id.toString();
  if (!isOwner(fromId)) return ctx.reply(`<blockquote>✞ 𝐎𝐖𝐍𝐄𝐑 𝐎𝐍𝐋𝐘
𝐌𝐄𝐍𝐆𝐇𝐀𝐏𝐔𝐒 𝐔𝐒𝐄𝐑 𝐏𝐑𝐄𝐌𝐈𝐔𝐌</blockquote>`, {
    parse_mode: "HTML"
  });

  const args = ctx.message.text.split(" ").slice(1);
  const targetId = args[0];

  if (!targetId)
    return ctx.reply(
      "<blockquote>⚠️ Gunakan format:\n<code>/delprem user_id</code>\n\n🧩 Contoh:\n<code>/delprem 12345678</code></blockquote>",
      { parse_mode: "HTML"
      }
    );
  
  if (isNaN(parseInt(targetId))) return ctx.reply("<blockquote>❌ ɪᴅ ᴛᴀʀɢᴇᴛ ʜᴀʀᴜs ʙᴇʀᴜᴘᴀ ᴀɴɢᴋᴀ.</blockquote>", { parse_mode: "HTML" });


  const before = roleData.premiums.length;
  roleData.premiums = roleData.premiums.filter(p => p.id !== targetId);
  saveRoles();

  if (roleData.premiums.length === before)
    return ctx.reply(`<blockquote>❌ User <code>${targetId}</code> tidak ditemukan di daftar premium.</blockquote>`, { parse_mode: "HTML" });

  ctx.reply(`<blockquote>✅ User <code>${targetId}</code> telah dihapus dari daftar Premium.</blockquote>`, { parse_mode: "HTML" });
});

bot.command("listprem", async (ctx) => {
  const userId = ctx.from.id.toString();
  if (!isOwner(userId))
    return ctx.reply("<blockquote>✞ 𝐎𝐖𝐍𝐄𝐑 𝐎𝐍𝐋𝐘 𝐌𝐄𝐋𝐈𝐇𝐀𝐓 𝐃𝐀𝐅𝐓𝐀𝐑 𝐏𝐑𝐄𝐌𝐈𝐔𝐌</blockquote>", { parse_mode: "HTML" });

  const data = roleData.premiums.filter(p => !isExpired(p.expireAt));
  if (data.length === 0)
    return ctx.reply("<blockquote>📭 𝘽𝙚𝙡𝙪𝙢 𝙖𝙙𝙖 𝙪𝙨𝙚𝙧 𝙋𝙧𝙚𝙢𝙞𝙪𝙢 𝙖𝙠𝙩𝙞𝙛.</blockquote>", { parse_mode: "HTML" });

  let text = "<blockquote>📜 <b>𝘿𝙖𝙛𝙩𝙖𝙧 𝙐𝙨𝙚𝙧 𝙋𝙧𝙚𝙢𝙞𝙪𝙢 𝘼𝙠𝙩𝙞𝙛</b>\n━━━━━━━━━━━━━━━━━━\n";

  for (const user of data) {
    const { id, expireAt } = user;
    const waktu = formatDurationText(expireAt);
    text += `👤 <b>ID:</b> <code>${id}</code>\n⏱ <b>Sisa:</b> ${waktu}\n\n`;
  }
  text += "</blockquote>";

  await ctx.reply(text, { parse_mode: "HTML" });
});

bot.command('addowner', async (ctx) => {
  const fromId = ctx.from.id.toString();
  const OWNER_ID_STR = OWNER_ID.toString();

  if (fromId !== OWNER_ID_STR) return ctx.reply("<blockquote>🚫 ʜᴀɴʏᴀ ᴏᴡɴᴇʀ ᴜᴛᴀᴍᴀ ʏᴀɴɢ ʙɪsᴀ ᴍᴇɴᴊᴀʟᴀɴᴋᴀɴ ᴘᴇʀɪɴᴛᴀʜ ɪɴɪ!</blockquote>", {
    parse_mode: "HTML"
  });

  const args = ctx.message.text.split(" ").slice(1);
  const targetId = args[0];
  const durasi = args[1];

  if (!targetId || !durasi)
    return ctx.reply(
      "<blockquote>⚠️ Gunakan format:\n<code>/addowner user_id durasi</code>\n\n🧩 Contoh:\n<code>/addowner 12345678 p</code></blockquote>",
      { parse_mode: "HTML"
      }
    );
  
  if (isNaN(parseInt(targetId))) return ctx.reply("<blockquote>❌ ɪᴅ ᴛᴀʀɢᴇᴛ ʜᴀʀᴜs ʙᴇʀᴜᴘᴀ ᴀɴɢᴋᴀ.</blockquote>", { parse_mode: "HTML" });


  const expireAt = parseDuration(durasi);
  if (!expireAt) return ctx.reply("⚠️ Durasi tidak valid! Gunakan d/w/m/p.");

  roleData.owners = roleData.owners.filter(o => o.id !== targetId);
  roleData.owners.push({ id: targetId, expireAt, startAt: Date.now() });
  saveRoles();

  const waktu = formatDurationText(expireAt);

  await ctx.reply(`<blockquote>✅ User <code>${targetId}</code> berhasil jadi <b>Owner</b> selama <b>${waktu}</b>!</blockquote>`, { parse_mode: "HTML" });

  try {
    await ctx.telegram.sendMessage(
      targetId,
      `<blockquote>👑 <b>Selamat!</b>\nAnda telah menjadi <b>Owner Bot</b>!\n\n🕒 Waktu aktif: <b>${waktu}</b>\n\nSelamat menikmati fitur eksklusif kami 🙌</blockquote>`,
      { parse_mode: "HTML"
      }
    );
  } catch {
    ctx.reply("<blockquote>⚠️ Tidak bisa kirim pesan ke user (mungkin belum start bot).</blockquote>", {
      parse_mode: "HTML"
    });
  }
});

bot.command("delowner", async (ctx) => {
  const fromId = ctx.from.id.toString();
  const OWNER_ID_STR = OWNER_ID.toString();

  if (fromId !== OWNER_ID_STR)
    return ctx.reply("<blockquote>🚫 Hanya owner utama yang bisa menjalankan perintah ini!</blockquote>", {
    parse_mode: "HTML"
  });

  const args = ctx.message.text.split(" ").slice(1);
  const targetId = args[0];

  if (!targetId)
    return ctx.reply(
      "<blockquote>⚠️ Gunakan format:\n<code>/delowner user_id</code>\n\n🧩 Contoh:\n<code>/delowner 12345678</code></blockquote>",
      { parse_mode: "HTML"
      }
    );
  
  if (isNaN(parseInt(targetId))) return ctx.reply("<blockquote>❌ ID target harus berupa angka.</blockquote>", { parse_mode: "HTML" });


  const before = roleData.owners.length;
  roleData.owners = roleData.owners.filter(o => o.id !== targetId);
  saveRoles();

  if (roleData.owners.length === before)
    return ctx.reply(`<blockquote>❌ User <code>${targetId}</code> tidak ditemukan di daftar owner.</blockquote>`, { parse_mode: "HTML" });

  ctx.reply(`<blockquote>✅ User <code>${targetId}</code> telah dihapus dari daftar Owner.</blockquote>`, { parse_mode: "HTML" });
});

bot.command("listowner", async (ctx) => {
  const userId = ctx.from.id.toString();
  const OWNER_ID_STR = OWNER_ID.toString();

  if (userId !== OWNER_ID_STR)
    return ctx.reply("<blockquote>🚫 Hanya owner utama yang bisa melihat daftar Owner!</blockquote>", { parse_mode: "HTML" });

  const data = roleData.owners.filter(o => !isExpired(o.expireAt));
  if (data.length === 0)
    return ctx.reply("<blockquote>📭 Belum ada owner tambahan aktif.</blockquote>", { parse_mode: "HTML" });

  let text = "<blockquote><b>Daftar Owner Tambahan Aktif</b>\n━━━━━━━━━━━━━━━━━━\n";
  text += `👤 <b>Owner Utama:</b> <code>${OWNER_ID_STR}</code>\n\n`;

  for (const user of data) {
    const { id, expireAt } = user;
    const waktu = formatDurationText(expireAt);
    text += `👤 <b>ID:</b> <code>${id}</code>\n⏱ <b>Sisa:</b> ${waktu}\n\n`;
  }
  text += "</blockquote>";

  await ctx.reply(text, { parse_mode: "HTML" });
});

// ===================== COMMAND GMAIL MANAGEMENT =====================

bot.command('addgmail', async (ctx) => {
  const userId = ctx.from.id;
  if (!isOwner(userId)) return ctx.reply('<blockquote>🚫 Hanya owner yang bisa menjalankan perintah ini.</blockquote>', { parse_mode: "HTML" });

  const args = ctx.message.text.trim().split(/\s+/);
  const user = args[1];
  
  const rawPass = args.slice(2).join('');
  const pass = rawPass.replace(/\s/g, ''); 

  if (!user || !pass) {
    return ctx.reply('<blockquote>❌ Format: <code>/addgmail email@gmail.com password_aplikasi</code>\n\n⚠️ Masukkan App Password 16 digit. Spasi akan otomatis dihapus oleh bot.</blockquote>', { parse_mode: "HTML" });
  }

  const accounts = getGmailAccounts();
  const existing = accounts.find(acc => acc.user === user);
  if (existing) {
    return ctx.reply('<blockquote>❌ Akun Gmail ini sudah terdaftar.</blockquote>', { parse_mode: "HTML" });
  }
  
  const newId = accounts.length > 0 ? accounts[accounts.length - 1].id + 1 : 1;
  accounts.push({ id: newId, user, pass, addedAt: Date.now() });
  saveGmailAccounts(accounts);

  await ctx.reply(`<blockquote>✅ <b>Akun Gmail Berhasil Ditambahkan!</b>\n\n🆔 ID: <b>${newId}</b>\n📧 Email: <code>${user}</code>\n🔑 Pass (Clean): <code>${pass}</code>\n\nPassword otomatis dibersihkan agar login sukses.</blockquote>`, { parse_mode: "HTML" });
});

bot.command('listgmail', async (ctx) => {
  const userId = ctx.from.id;
  if (!isOwner(userId)) return ctx.reply('<blockquote>🚫 Hanya owner yang bisa menjalankan perintah ini.</blockquote>', { parse_mode: "HTML" });

  const accounts = getGmailAccounts();
  if (accounts.length === 0) {
    return ctx.reply('<blockquote>📋 Tidak ada akun Gmail pengirim terdaftar.</blockquote>', { parse_mode: "HTML" });
  }
  
  const settings = readDb(SETTINGS_DB);
  const activeId = settings.active_email_id;

  let text = '<blockquote>📧 <b>Daftar Akun Pengirim Gmail</b>\n━━━━━━━━━━━━━━━━━━\n';
  
  accounts.forEach(acc => {
    const status = acc.id === activeId ? '✅ (Aktif)' : '(Idle)';
    text += `🆔 <b>ID:</b> <code>${acc.id}</code> ${status}\n`;
    text += `👤 <b>User:</b> <code>${acc.user}</code>\n`;
    text += `🗓 <b>Ditambahkan:</b> ${new Date(acc.addedAt).toLocaleDateString('id-ID')}\n\n`;
  });
  text += '</blockquote>';
  
  await ctx.reply(text, { parse_mode: "HTML" });
});

bot.command('delgmail', async (ctx) => {
  const userId = ctx.from.id;
  if (!isOwner(userId)) return ctx.reply('<blockquote>🚫 Hanya owner yang bisa menjalankan perintah ini.</blockquote>', { parse_mode: "HTML" });

  const args = ctx.message.text.split(" ").slice(1);
  const targetId = parseInt(args[0]);

  if (isNaN(targetId)) {
    return ctx.reply('<blockquote>❌ Format: <code>/delgmail &lt;id&gt;</code></blockquote>', { parse_mode: "HTML" });
  }

  let accounts = getGmailAccounts();
  const initialLength = accounts.length;
  accounts = accounts.filter(acc => acc.id !== targetId);
  
  if (accounts.length === initialLength) {
    return ctx.reply(`<blockquote>❌ Akun Gmail ID <code>${targetId}</code> tidak ditemukan.</blockquote>`, { parse_mode: "HTML" });
  }

  saveGmailAccounts(accounts);
  await ctx.reply(`<blockquote>✅ Akun Gmail ID <b>${targetId}</b> berhasil dihapus.</blockquote>`, { parse_mode: "HTML" });
});

// ===================== COMMAND MT MANAGEMENT =====================

bot.command('setmt', async (ctx) => { 
  const userId = ctx.message.from.id;
  
  if (!isOwner(userId)) {
    return ctx.reply('<blockquote>❌ Hanya owner yang bisa mengatur MT.</blockquote>', { parse_mode: 'HTML' });
  }

  const messageText = ctx.message.text;
  const parts = messageText.replace('/setmt', '').trim().split('|').map(p => p.trim());

  if (parts.length < 3) {
    return ctx.reply('<blockquote>❌ Format: <code>/setmt &lt;email_tujuan&gt; | &lt;subjek&gt; | &lt;isi_pesan&gt;</code></blockquote>', { parse_mode: 'HTML' });
  }

  const [to_email, subject, body] = parts;

  if (!body.includes('{nomor}')) {
    return ctx.reply('<blockquote>❌ Isi pesan wajib mengandung <code>{nomor}</code> untuk placeholder nomor WhatsApp.</blockquote>', { parse_mode: 'HTML' });
  }

  try {
      const mtTextsArray = getMtTexts();
      const newId = mtTextsArray.length > 0 ? mtTextsArray[mtTextsArray.length - 1].id + 1 : 1;

      mtTextsArray.push({ id: newId, to_email, subject, body });
      writeDb(MT_FILE, mtTextsArray);
        
      await ctx.reply(`<blockquote>✅ MT ID <b>${newId}</b> berhasil ditambahkan.\nSubjek: ${subject}\nEmail Tujuan: ${to_email}</blockquote>`, { parse_mode: 'HTML' });

  } catch (e) {
      console.error('Error setmt:', e);
      await sendOwnerError(ctx, e, 'SetMT Write Error');
      return ctx.reply('<blockquote>⚠️ Gagal menyimpan template.</blockquote>', { parse_mode: 'HTML' });
  }
});

bot.command('setactivemt', async (ctx) => {
  const userId = ctx.message.from.id;
  
  if (!isOwner(userId)) {
    return ctx.reply('<blockquote>❌ Hanya owner yang bisa mengatur MT aktif.</blockquote>', { parse_mode: 'HTML' });
  }

  const args = ctx.message.text.split(' ').slice(1);
  if (args.length === 0) {
    return ctx.reply('<blockquote>❌ Format: <code>/setactivemt &lt;id_mt&gt;</code></blockquote>', { parse_mode: 'HTML' });
  }

  const id = parseInt(args[0]);
  if (isNaN(id)) {
      return ctx.reply('<blockquote>❌ ID MT harus berupa angka.</blockquote>', { parse_mode: 'HTML' });
  }

  try {
      const mtText = getMtTextById(id);

      if (!mtText) {
        return ctx.reply(`<blockquote>❌ MT ID ${id} tidak ditemukan.</blockquote>`, { parse_mode: 'HTML' });
      }

      const settings = readDb(SETTINGS_DB);
      settings.active_mt_id = id;
      writeDb(SETTINGS_DB, settings);

      await ctx.reply(`<blockquote>✅ Template banding aktif disetel ke <b>ID ${id}</b> (Subjek: ${mtText.subject})</blockquote>`, { parse_mode: 'HTML' });
  } catch (e) {
      console.error('Error setactivemt:', e);
      await sendOwnerError(ctx, e, 'SetActiveMT Write Error');
      return ctx.reply('<blockquote>⚠️ Gagal menyimpan pengaturan.</blockquote>', { parse_mode: 'HTML' });
  }
});

bot.command('listmt', async (ctx) => {
  const userId = ctx.message.from.id;
  
  if (!isOwner(userId)) {
    return ctx.reply('<blockquote>❌ Hanya owner yang bisa melihat daftar MT.</blockquote>', { parse_mode: 'HTML' });
  }

  try {
      const mtTextsArray = getMtTexts();
      const settings = readDb(SETTINGS_DB);
      const activeId = settings.active_mt_id;

      if (mtTextsArray.length === 0) {
        return ctx.reply('<blockquote>📋 Tidak ada template banding yang tersedia.</blockquote>', { parse_mode: 'HTML' });
      }

      let text = `<blockquote>📋 <b>Daftar Template Banding</b>:\n\n`;
      mtTextsArray.forEach(mt => {
        text += `ID: <code>${mt.id}</code> ${mt.id === activeId ? '✅' : ''}\n`;
        text += `Subjek: ${mt.subject}\n`;
        text += `Email: ${mt.to_email}\n`;
        text += `--- \n`;
      });
      text += '</blockquote>';

      await ctx.reply(text, { parse_mode: 'HTML' });
  } catch (e) {
      console.error('Error listmt:', e);
      await sendOwnerError(ctx, e, 'ListMT Read Error');
      return ctx.reply('<blockquote>⚠️ Gagal membaca data template.</blockquote>', { parse_mode: 'HTML' });
  }
});

bot.command('delwa', async (ctx) => {
  const userId = ctx.from.id.toString();
  if (!isOwner(userId)) {
    return ctx.reply('<blockquote>❌ Hanya owner yang bisa menghapus session WhatsApp.</blockquote>', { parse_mode: 'HTML' });
  }
  
  await ctx.reply(
    '<blockquote>⚠️ <b>Fitur koneksi WhatsApp telah dinonaktifkan!</b>\n\nFokus bot saat ini adalah pada fitur /fix (banding API) saja.</blockquote>',
    { parse_mode: 'HTML' }
  );
});

// ===================== COMMAND MORE =====================

bot.command('cekid', async (ctx) => {
    return ctx.reply(`<blockquote>🛠️ Fitur /cekid di sini masih dalam pengembangan. Silakan gunakan /info untuk ID Anda.</blockquote>`, { parse_mode: 'HTML' });
});

bot.command('tourl', async (ctx) => {
    try {
      // Expect user to reply to a photo or send /tourl as reply
      const replied = ctx.message.reply_to_message;
      let photoMsg = replied || ctx.message;

      const photo = photoMsg.photo ? photoMsg.photo : null;
      if (!photo) {
        return ctx.reply('<blockquote>❌ Reply ke pesan foto atau kirim foto lalu reply dengan /tourl untuk mengunggah ke Catbox.</blockquote>', { parse_mode: 'HTML' });
      }

      // Ambil ukuran terbesar
      const fileId = photo[photo.length - 1].file_id;

      await ctx.reply('<blockquote>⏳ Mengunggah foto ke Catbox, tunggu sebentar...</blockquote>', { parse_mode: 'HTML' });

      const fileLink = await ctx.telegram.getFileLink(fileId);

      const fileResp = await axios.get(fileLink.href, { responseType: 'arraybuffer' });
      const buffer = Buffer.from(fileResp.data);

      const FormData = (await import('form-data')).default;
      const form = new FormData();
      form.append('fileToUpload', buffer, { filename: 'image.jpg' });

      const uploadResp = await axios.post('https://catbox.moe/user/api.php', form, { headers: form.getHeaders(), maxBodyLength: Infinity });

      const resultUrl = (uploadResp && uploadResp.data) ? uploadResp.data.toString().trim() : null;
      if (resultUrl && resultUrl.startsWith('http')) {
        return ctx.reply(`<blockquote>✅ Upload sukses:\n${resultUrl}</blockquote>`, { parse_mode: 'HTML' });
      } else {
        console.error('Catbox upload unexpected response:', uploadResp.data);
        return ctx.reply('<blockquote>❌ Gagal mengunggah ke Catbox. Coba lagi nanti.</blockquote>', { parse_mode: 'HTML' });
      }
    } catch (error) {
      console.error('Error /tourl:', error?.message || error);
      return ctx.reply(`<blockquote>❌ Terjadi kesalahan saat upload: ${error?.message || 'unknown'}</blockquote>`, { parse_mode: 'HTML' });
    }
});

// Handler error bot Telegram 
bot.catch(async (error, ctx) => {
  console.error('❌ Error Telegram Bot:', error);
  
  await sendOwnerError(ctx, error, 'Bot Catch Error');

  try {
    await ctx.reply('<blockquote>❌ Terjadi kesalahan sistem. Silakan coba lagi atau hubungi admin.</blockquote>', { parse_mode: 'HTML' }).catch(e => {
      console.error('Gagal kirim pesan error ke user:', e);
    });
  } catch (e) {
    // Ignore errors in error handler
  }
});

// Start semua services
async function startAll() {
  try {
    console.log('🚀 Starting Telegram Bot...');
    
    if (!fs.existsSync(DATABASE_DIR)) fs.mkdirSync(DATABASE_DIR);
    if (fs.existsSync(LAST_BACKUP_FILE)) {
      lastBackupTimestamp = parseInt(fs.readFileSync(LAST_BACKUP_FILE, 'utf8'));
    }
    
    initAllDb(); 
    loadData();
    loadRoles();
    
    // Middleware: sinkronisasi akses setiap kali user berinteraksi
    bot.use(async (ctx, next) => {
      try {
        if (ctx.from && ctx.from.id) {
          await syncUserAccess(ctx.from.id, ctx);
        }
      } catch (e) {
        console.warn('Middleware syncUserAccess error:', e.message || e);
      }
      return next();
    });

    startAutomaticBackup();
    
    // Start WhatsApp connection in background
    startWhatsApp().catch(error => {
      console.error('Gagal start WhatsApp:', error);
    });
    
    await bot.launch();
    console.log('✅ Telegram Bot berhasil dijalankan');
    
    try {
      await bot.telegram.sendMessage(
        OWNER_ID,
        `<blockquote>🤖 <b>𝘽𝙊𝙏 𝘼𝘾𝙏𝙄𝙑𝙀</b> ✅✅\n\n` +
        `𝚆𝚊𝚔𝚝𝚞: ${getWIBTime()}\n` +
        `𝚂𝚝𝚊𝚝𝚞𝚜: 𝙾𝚗𝚕𝚒𝚗𝚎 𝚍𝚊𝚗 𝚜𝚒𝚊𝚙 𝚍𝚒𝚐𝚞𝚗𝚊𝚔𝚊𝚗\n\n` +
        `*𝙵𝚘𝚔𝚞𝚜 𝚋𝚘𝚝 𝚙𝚊𝚍𝚊 /𝚏𝚒𝚡 (𝚋𝚊𝚗𝚍𝚒𝚗𝚐 𝙰𝙿𝙸) 𝚜𝚊𝚓𝚊.*</blockquote>`,
        { parse_mode: 'HTML' }
      );
    } catch (error) {
      console.error('Gagal kirim notifikasi ke owner:', error);
    }
    
    console.log('\n📋 BOT INFORMATION:');
    console.log('• WhatsApp: ' + (isWhatsAppConnected ? 'Connected' : 'Connecting...'));
    console.log('• Telegram: Connected');
    console.log('• Owner ID:', OWNER_ID);
    console.log('• Cooldown: 360 detik untuk cekbio, 1000 detik untuk file');
    console.log('• Max Numbers: 300 per command (kecuali /cekbiofile)');
    console.log('• File Support: TXT, CSV, XLSX untuk /cekbiofile');
    console.log('• Gunakan /start di bot Telegram untuk mulai');
    
  } catch (error) {
    console.error('❌ Gagal memulai bot:', error);
    process.exit(1);
  }
}

// Graceful shutdown
process.once('SIGINT', () => {
  console.log('\n🛑 Shutting down bot...');
  bot.stop();
  if (whatsappSock) whatsappSock.end();
  process.exit(0);
});

process.once('SIGTERM', () => {
  console.log('\n🛑 Shutting down bot...');
  bot.stop();
  if (whatsappSock) whatsappSock.end();
  process.exit(0);
});

// Start the bot
startAll();