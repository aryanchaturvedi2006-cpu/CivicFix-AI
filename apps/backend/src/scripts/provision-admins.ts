import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { env } from '../config/env.js';
import { UserModel } from '../models/user.model.js';
import { Role } from '../constants/roles.js';

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const visible = local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const mutableStdout = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    const rl = readline.createInterface({
      input: process.stdin,
      output: mutableStdout,
      terminal: true,
    });
    process.stdout.write(question);
    rl.question('', (answer) => {
      process.stdout.write('\n');
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function provisionAdmins(): Promise<void> {
  const primaryEmail = (process.env.PRIMARY_ADMIN_EMAIL || 'aryanchaturvedi2006@gmail.com').toLowerCase().trim();
  const secondaryEmail = process.env.SECONDARY_ADMIN_EMAIL?.toLowerCase().trim();
  const secondaryName = process.env.SECONDARY_ADMIN_NAME?.trim() || 'Co-Administrator';

  if (!secondaryEmail) {
    throw new Error('Missing SECONDARY_ADMIN_EMAIL environment variable. Refusing to invent credentials.');
  }

  let primaryPassword = process.env.PRIMARY_ADMIN_PASSWORD?.trim() || '';
  if (!primaryPassword) {
    primaryPassword = await promptHidden(
      `Enter new password for Primary Admin (${maskEmail(primaryEmail)}) [leave blank to keep existing]: `
    );
  }

  if (primaryPassword && primaryPassword.length < 8) {
    throw new Error('PRIMARY_ADMIN_PASSWORD must be at least 8 characters long.');
  }

  let secondaryPassword = process.env.SECONDARY_ADMIN_PASSWORD?.trim() || '';
  if (!secondaryPassword) {
    secondaryPassword = await promptHidden(
      `Enter password for Secondary Admin (${maskEmail(secondaryEmail)}): `
    );
  }

  if (!secondaryPassword || secondaryPassword.length < 8) {
    throw new Error('SECONDARY_ADMIN_PASSWORD must be at least 8 characters long.');
  }

  await mongoose.connect(env.MONGODB_URI);

  try {
    // 1. Validate & Promote Primary Admin
    const primaryUser = await UserModel.findOne({ email: primaryEmail });
    if (!primaryUser) {
      throw new Error(`Primary admin account (${maskEmail(primaryEmail)}) not found in MongoDB.`);
    }

    const previousRole = primaryUser.role;
    primaryUser.role = Role.ADMIN;
    if (primaryPassword) {
      primaryUser.passwordHash = await bcrypt.hash(primaryPassword, 12);
    }
    await primaryUser.save();
    console.log(
      `Primary Admin (${maskEmail(primaryEmail)}): role updated ${previousRole} -> ${primaryUser.role}`
    );

    // 2. Provision Secondary Admin (idempotent)
    const secondaryHash = await bcrypt.hash(secondaryPassword, 12);
    const existingSecondary = await UserModel.findOne({ email: secondaryEmail });

    if (existingSecondary) {
      const prevSecRole = existingSecondary.role;
      existingSecondary.role = Role.ADMIN;
      existingSecondary.passwordHash = secondaryHash;
      existingSecondary.isActive = true;
      await existingSecondary.save();
      console.log(
        `Secondary Admin (${maskEmail(secondaryEmail)}): updated existing account (${prevSecRole} -> ADMIN)`
      );
    } else {
      await UserModel.create({
        email: secondaryEmail,
        fullName: secondaryName,
        passwordHash: secondaryHash,
        role: Role.ADMIN,
        isActive: true,
      });
      console.log(`Secondary Admin (${maskEmail(secondaryEmail)}): created new ADMIN account`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

provisionAdmins()
  .then(() => {
    console.log('Admin provisioning completed successfully.');
    process.exit(0);
  })
  .catch((err) => {
    console.error('Admin provisioning failed:', err.message);
    process.exit(1);
  });
