// Single source of truth for the sample campaign: it becomes the .xlsx file in sample-data/,
// the data the website opens on, and the replies played against it.
// All addresses are on the reserved .test domain, so nothing real is ever emailed.
export const CREATORS = [
  ['creator_id', 'name', 'email', 'niche', 'standard_fee', 'max_fee'],
  ['D01', 'Riya Kapoor', 'riya.kapoor@creators.test', 'Skincare', 10000, 14000],
  ['D02', 'Arjun Mehta', 'arjun.mehta@creators.test', 'Skincare', 5000, 6000],
  ['D03', 'Meera Nair', 'meera.nair@creators.test', 'Skincare', 8000, 9000],
  ['D04', 'Kabir Shah', 'kabir.shah@creators.test', 'Beauty', 7000, 8000],
  ['D05', 'Isha Verma', 'isha.verma@creators.test', 'Beauty', 6000, 7000],
  ['D06', 'Dev Malhotra', 'dev.malhotra@creators.test', 'Wellness', 6000, 7000],
  ['D07', 'Zoya Khan', 'zoya.khan@creators.test', 'Skincare', 9000, 11000],
  ['D08', 'Neil Fernandes', 'neil.fernandes@creators.test', 'Beauty', 5500, 6500],
  ['D09', 'Ananya Iyer', 'ananya.iyer@creators.test', 'Skincare', 7500, 9500],
  ['D10', 'Rohan Gupta', 'rohan.gupta@creators.test', 'Lifestyle', 4500, 5500],
  ['D11', 'Sana Qureshi', 'sana.qureshi@creators.test', 'Beauty', 8500, 10000],
  ['D12', 'Vikram Rao', 'vikram.rao@creators.test', 'Wellness', 6500, 7500],
];

const DELIVERABLES = ['1 Reel and 2 Stories', '1 Reel and 2 Stories', '2 Reels', '1 Reel and 2 Stories', '1 Reel', '3 Stories',
  '1 Reel and 2 Stories', '1 Reel and 3 Stories', '2 Reels and 2 Stories', '3 Stories', '1 Reel and 2 Stories', '1 Reel'];

export const INVITATIONS = [
  ['invite_id', 'creator_id', 'campaign', 'deliverables', 'post_deadline', 'manager_email'],
  ...CREATORS.slice(1).map((c, n) => [`INV-${101 + n}`, c[0], 'Glow Serum Launch', DELIVERABLES[n], '2026-12-20', 'manager@glowleaf.test']),
];

// [invite number (1-based), creator's reply]. Invite 7 never replies. Phrases are plain on purpose so they read the same with or without the AI.
export const REPLIES = [
  [1, "Sounds good, I'm in"],
  [2, 'Could you do 6000?'],
  [3, 'I want 12000 for this'],
  [3, 'No, 12000 or nothing'],
  [4, 'Yes, but I need exclusivity for 6 months'],
  [5, 'hmm let me think'],
  [5, 'not sure really'],
  [6, 'Please stop emailing me'],
  [8, 'This is a scam, I will talk to my lawyer'],
  [9, 'haan theek hai, ho jayega'],
  [10, 'Can I reuse the content in my own ads?'],
  [11, 'Could you do 9500 please?'],
  [12, 'Could you do 7000?'],
];
export const SILENT = [7];
