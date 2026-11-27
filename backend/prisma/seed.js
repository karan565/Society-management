/**
 * Single seeder.
 *   node prisma/seed.js           -> Super Admin only (from SUPER_ADMIN_* env)
 *   node prisma/seed.js --demo    -> Super Admin + "Amardeep Apartment" demo society (never in production)
 * Safe to re-run: existing accounts are left untouched.
 */
import bcrypt from 'bcryptjs';

import { config } from '../src/config.js';
import { prisma } from '../src/db.js';

const ROUNDS = 12;
const DEMO_SOCIETY = 'Amardeep Apartment';
const DEMO_PASSWORD = 'Pass@123';
const wings = {
  A: ['Aarav Sharma', 'Priya Verma', 'Rohan Mehta', 'Ananya Gupta', 'Vikram Shah', 'Neha Patel'],
  B: ['Arjun Rao', 'Kavya Iyer', 'Siddharth Nair', 'Ishita Joshi', 'Aditya Kulkarni', 'Meera Desai', 'Rahul Chatterjee',
    'Pooja Reddy', 'Karan Malhotra', 'Sneha Banerjee', 'Nikhil Sinha', 'Divya Menon', 'Manish Yadav', 'Tanvi Kapoor'],
  C: ['Devansh Mishra', 'Ritika Das', 'Harsh Vora', 'Simran Kaur', 'Pranav Bhat', 'Aditi Saxena', 'Mohit Arora', 'Nandini Pillai']
};
const admins = [
  ['chairperson@amardeep.com', 'Sanjay Deshmukh', 'Chairperson'],
  ['secretary@amardeep.com', 'Kavita Nair', 'Secretary'],
  ['cashier@amardeep.com', 'Rajesh Iyer', 'Cashier']
];

async function seedSuperAdmin() {
  const existing = await prisma.user.findUnique({ where: { email: config.superAdminEmail } });
  if (existing) {
    if (existing.role !== 'SUPER_ADMIN') throw new Error('Configured bootstrap email is already used by a non-Super Admin account.');
    return console.log(`Super Admin ${config.superAdminEmail} already exists.`);
  }
  await prisma.user.create({
    data: {
      name: config.superAdminName,
      email: config.superAdminEmail,
      passwordHash: await bcrypt.hash(config.superAdminPassword, ROUNDS),
      role: 'SUPER_ADMIN',
      title: 'Developer'
    }
  });
  console.log(`Created Super Admin ${config.superAdminEmail}.`);
}

async function seedDemo() {
  if (process.env.NODE_ENV === 'production') throw new Error('The demo seed cannot be run in production.');
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, ROUNDS);
  const society =
    (await prisma.society.findFirst({ where: { name: DEMO_SOCIETY }, select: { id: true } })) ??
    (await prisma.society.create({ data: { name: DEMO_SOCIETY }, select: { id: true } }));

  const residents = Object.entries(wings).flatMap(([wing, names]) =>
    names.map((name, index) => {
      const apartment = `${wing}-${index + 1}`;
      return { name, apartment, email: `${wing}${index + 1}@amardeep.com`.toLowerCase(), role: 'RESIDENT', title: 'Resident' };
    })
  );
  const committee = admins.map(([email, name, title]) => ({ email, name, title, apartment: '', role: 'ADMIN' }));
  const { count } = await prisma.user.createMany({
    data: [...residents, ...committee].map((account) => ({ ...account, societyId: society.id, passwordHash })),
    skipDuplicates: true
  });
  console.log(`Demo society "${DEMO_SOCIETY}": ${count} new accounts (password ${DEMO_PASSWORD}).`);
}

try {
  await seedSuperAdmin();
  if (process.argv.includes('--demo')) await seedDemo();
} finally {
  await prisma.$disconnect();
}
