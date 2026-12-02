import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import { UserModel } from '../models/index.js';
import { env } from '../config/env.js';
import { Role } from '../constants/roles.js';
import { ConflictError, ForbiddenError, UnauthorizedError, NotFoundError } from '../utils/errors.js';
import { TokenService, GeneratedTokens, TokenPayload } from './token.service.js';
import { AuditService } from './audit.service.js';
import { RegisterCitizenInput, LoginInput } from '../validators/auth.validator.js';

export interface UserResponse {
  id: string;
  email: string;
  fullName: string;
  phone?: string | null;
  role: Role;
  departmentId?: string | null;
  department?: {
    id: string;
    name: string;
    code: string;
  } | null;
  createdAt: Date;
}

export interface AuthResult {
  user: UserResponse;
  tokens: GeneratedTokens;
}

export class AuthService {
  /**
   * Registers a new citizen user.
   */
  public static async registerCitizen(
    input: RegisterCitizenInput,
    userAgent?: string,
    ipAddress?: string
  ): Promise<AuthResult> {
    const normalizedEmail = input.email.toLowerCase().trim();

    // 1. Check for duplicate email
    const existingEmail = await UserModel.findOne({
      email: normalizedEmail,
    });
    if (existingEmail) {
      throw new ConflictError('A user with this email address already exists', 'EMAIL_IN_USE');
    }

    // 2. Check for duplicate phone if provided
    if (input.phone) {
      const existingPhone = await UserModel.findOne({
        phone: input.phone.trim(),
      });
      if (existingPhone) {
        throw new ConflictError('A user with this phone number already exists', 'PHONE_IN_USE');
      }
    }

    // 3. Hash password
    const passwordHash = await bcrypt.hash(input.password, env.BCRYPT_SALT_ROUNDS);

    // 4. Create citizen user
    const newUser = await UserModel.create({
      email: normalizedEmail,
      passwordHash,
      fullName: input.fullName.trim(),
      phone: input.phone ? input.phone.trim() : null,
      role: Role.CITIZEN,
      isActive: true,
    });

    const userIdStr = newUser._id ? newUser._id.toString() : (newUser as any).id;

    const tokenPayload: TokenPayload = {
      sub: userIdStr,
      email: newUser.email,
      role: newUser.role as Role,
      fullName: newUser.fullName,
      departmentId: newUser.departmentId ? newUser.departmentId.toString() : null,
    };

    // 5. Create secure session with token rotation
    const tokens = await TokenService.createSession(tokenPayload, userAgent, ipAddress);

    // 6. Record non-sensitive audit log
    await AuditService.log({
      userId: userIdStr,
      action: 'USER_REGISTERED',
      entity: 'User',
      entityId: userIdStr,
      newValues: {
        email: newUser.email,
        fullName: newUser.fullName,
        role: newUser.role,
      },
      ipAddress,
      userAgent,
    });

    return {
      user: {
        id: userIdStr,
        email: newUser.email,
        fullName: newUser.fullName,
        phone: newUser.phone,
        role: newUser.role as Role,
        departmentId: newUser.departmentId ? newUser.departmentId.toString() : null,
        createdAt: newUser.createdAt,
      },
      tokens,
    };
  }

  /**
   * Authenticates user credentials and issues tokens.
   */
  public static async login(
    input: LoginInput,
    userAgent?: string,
    ipAddress?: string
  ): Promise<AuthResult> {
    const normalizedEmail = input.email.toLowerCase().trim();
    const user = await UserModel.findOne({ email: normalizedEmail })
      .select('+passwordHash')
      .populate('departmentId', 'name code');

    // Timing-safe constant-time comparison defense
    if (!user) {
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    if (!user.isActive) {
      throw new UnauthorizedError('Your account has been deactivated. Please contact support.', 'ACCOUNT_DEACTIVATED');
    }

    if (user.role === Role.WORKER) {
      throw new UnauthorizedError(
        'Field worker accounts are disabled. Please sign in with a Citizen or Admin account.',
        'WORKER_LOGIN_DISABLED'
      );
    }

    const isPasswordValid = await bcrypt.compare(input.password, user.passwordHash);
    const userIdStr = user._id ? user._id.toString() : (user as any).id;

    if (!isPasswordValid) {
      await AuditService.log({
        userId: userIdStr,
        action: 'FAILED_LOGIN_ATTEMPT',
        entity: 'User',
        entityId: userIdStr,
        ipAddress,
        userAgent,
      });
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const departmentPopulated = user.departmentId as any;
    const departmentIdStr = departmentPopulated
      ? (departmentPopulated._id?.toString() || departmentPopulated.id?.toString() || user.departmentId?.toString())
      : null;

    const departmentObj =
      departmentPopulated && typeof departmentPopulated === 'object' && 'name' in departmentPopulated
        ? {
            id: departmentPopulated._id?.toString() || departmentPopulated.id?.toString(),
            name: departmentPopulated.name,
            code: departmentPopulated.code,
          }
        : null;

    const tokenPayload: TokenPayload = {
      sub: userIdStr,
      email: user.email,
      role: user.role as Role,
      fullName: user.fullName,
      departmentId: departmentIdStr,
    };

    const tokens = await TokenService.createSession(tokenPayload, userAgent, ipAddress);

    await AuditService.log({
      userId: userIdStr,
      action: 'USER_LOGIN',
      entity: 'User',
      entityId: userIdStr,
      ipAddress,
      userAgent,
    });

    return {
      user: {
        id: userIdStr,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        role: user.role as Role,
        departmentId: departmentIdStr,
        department: departmentObj,
        createdAt: user.createdAt,
      },
      tokens,
    };
  }

  /**
   * Refreshes access token and rotates refresh token.
   */
  public static async refresh(
    refreshToken: string,
    userAgent?: string,
    ipAddress?: string
  ): Promise<GeneratedTokens> {
    return TokenService.rotateSession(refreshToken, userAgent, ipAddress);
  }

  /**
   * Revokes the refresh token session on logout and logs the audit event.
   */
  public static async logout(
    refreshToken: string,
    userAgent?: string,
    ipAddress?: string
  ): Promise<void> {
    await TokenService.revokeSession(refreshToken, userAgent, ipAddress);
  }

  /**
   * Fetches profile of currently authenticated user.
   */
  public static async getProfile(userId: string): Promise<UserResponse> {
    const user = await UserModel.findById(userId).populate('departmentId', 'name code');

    if (!user) {
      throw new NotFoundError('User profile not found');
    }

    const userIdStr = user._id ? user._id.toString() : (user as any).id;
    const departmentPopulated = user.departmentId as any;
    const departmentIdStr = departmentPopulated
      ? (departmentPopulated._id?.toString() || departmentPopulated.id?.toString() || user.departmentId?.toString())
      : null;

    const departmentObj =
      departmentPopulated && typeof departmentPopulated === 'object' && 'name' in departmentPopulated
        ? {
            id: departmentPopulated._id?.toString() || departmentPopulated.id?.toString(),
            name: departmentPopulated.name,
            code: departmentPopulated.code,
          }
        : null;

    return {
      id: userIdStr,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      role: user.role as Role,
      departmentId: departmentIdStr,
      department: departmentObj,
      createdAt: user.createdAt,
    };
  }

  /**
   * Authenticates or registers a CITIZEN user via verified Google ID token.
   * Strictly prohibited for ADMIN, AUTHORITY, and WORKER accounts.
   */
  public static async loginWithGoogle(
    idToken: string,
    userAgent?: string,
    ipAddress?: string
  ): Promise<AuthResult> {
    if (!idToken || typeof idToken !== 'string') {
      throw new UnauthorizedError('Google ID token is required.', 'INVALID_GOOGLE_TOKEN');
    }

    let tokenInfo: any;
    try {
      const response = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
      );
      if (!response.ok) {
        throw new UnauthorizedError('Invalid or expired Google ID token.', 'INVALID_GOOGLE_TOKEN');
      }
      tokenInfo = await response.json();
    } catch (err) {
      if (err instanceof UnauthorizedError) throw err;
      throw new UnauthorizedError('Unable to verify Google ID token.', 'GOOGLE_VERIFICATION_FAILED');
    }

    const emailVerified = tokenInfo?.email_verified === true || tokenInfo?.email_verified === 'true';
    const googleSub = typeof tokenInfo?.sub === 'string' ? tokenInfo.sub.trim() : '';
    const rawEmail = typeof tokenInfo?.email === 'string' ? tokenInfo.email : '';
    const expSeconds = Number(tokenInfo?.exp || 0);

    if (!emailVerified || !googleSub || !rawEmail) {
      throw new UnauthorizedError('Google account email is not verified.', 'UNVERIFIED_GOOGLE_EMAIL');
    }

    if (!expSeconds || expSeconds * 1000 <= Date.now()) {
      throw new UnauthorizedError('Google ID token has expired.', 'EXPIRED_GOOGLE_TOKEN');
    }

    if (!env.GOOGLE_CLIENT_ID) {
      throw new UnauthorizedError(
        'Google OAuth is not configured on the server.',
        'GOOGLE_OAUTH_NOT_CONFIGURED'
      );
    }

    if (tokenInfo?.aud !== env.GOOGLE_CLIENT_ID) {
      throw new UnauthorizedError('Google token audience mismatch.', 'INVALID_GOOGLE_AUDIENCE');
    }

    const normalizedEmail = rawEmail.toLowerCase().trim();
    let user = await UserModel.findOne({
      $or: [{ googleId: googleSub }, { email: normalizedEmail }],
    });

    if (user) {
      if (!user.isActive) {
        throw new UnauthorizedError(
          'Your account has been deactivated. Please contact support.',
          'ACCOUNT_DEACTIVATED'
        );
      }

      if (![Role.CITIZEN, Role.AUTHORITY, Role.ADMIN].includes(user.role)) {
        throw new ForbiddenError(
          'Google Sign-In is not enabled for this account role.',
          'GOOGLE_AUTH_ROLE_NOT_ALLOWED'
        );
      }

      if (user.googleId && user.googleId !== googleSub) {
        throw new UnauthorizedError(
          'This email is already linked to another Google account.',
          'GOOGLE_ACCOUNT_MISMATCH'
        );
      }

      if (!user.googleId) {
        user.googleId = googleSub;
        await user.save();
      }
    } else {
      const randomSecret = crypto.randomBytes(32).toString('hex');
      const passwordHash = await bcrypt.hash(randomSecret, env.BCRYPT_SALT_ROUNDS);
      const displayName =
        typeof tokenInfo?.name === 'string' && tokenInfo.name.trim()
          ? tokenInfo.name.trim()
          : normalizedEmail.split('@')[0];

      user = await UserModel.create({
        email: normalizedEmail,
        googleId: googleSub,
        passwordHash,
        fullName: displayName,
        role: Role.CITIZEN,
        isActive: true,
      });
    }

    const userIdStr = user._id ? user._id.toString() : (user as any).id;
    const tokenPayload: TokenPayload = {
      sub: userIdStr,
      email: user.email,
      role: Role.CITIZEN,
      fullName: user.fullName,
      departmentId: null,
    };

    const tokens = await TokenService.createSession(tokenPayload, userAgent, ipAddress);

    await AuditService.log({
      userId: userIdStr,
      action: 'USER_GOOGLE_LOGIN',
      entity: 'User',
      entityId: userIdStr,
      ipAddress,
      userAgent,
    });

    return {
      user: {
        id: userIdStr,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        role: Role.CITIZEN,
        departmentId: null,
        department: null,
        createdAt: user.createdAt,
      },
      tokens,
    };
  }
}
