import { PrismaClient, Prisma } from '@prisma/client';
import { hashPassword } from '../src/common/utils/password.util';

const prisma = new PrismaClient();

const PERMISSIONS: Array<{ key: string; module: string; description: string }> = [
  { key: 'products.read', module: 'products', description: 'View products' },
  { key: 'products.write', module: 'products', description: 'Create/update/archive products' },
  { key: 'categories.write', module: 'categories', description: 'Manage categories' },
  { key: 'inventory.read', module: 'inventory', description: 'View inventory & movements' },
  { key: 'inventory.adjust', module: 'inventory', description: 'Adjust stock quantities' },
  { key: 'orders.read', module: 'orders', description: 'View orders' },
  { key: 'orders.update', module: 'orders', description: 'Update order status or cancel' },
  { key: 'customers.read', module: 'customers', description: 'View customers' },
  { key: 'payments.read', module: 'payments', description: 'View payment records' },
  { key: 'payments.configure', module: 'payments', description: 'Configure payment providers' },
  { key: 'refunds.create', module: 'refunds', description: 'Process refunds' },
  { key: 'shipping.manage', module: 'shipping', description: 'Manage shipping zones & shipments' },
  { key: 'settings.manage', module: 'settings', description: 'Manage store & country settings' },
  { key: 'roles.manage', module: 'rbac', description: 'Manage admin users, roles & permissions' },
  { key: 'reports.read', module: 'reports', description: 'View sales and analytics reports' },
  { key: 'audit.read', module: 'audit', description: 'View audit logs' },
];

const ROLES: Array<{ slug: string; nameAr: string; nameEn: string; perms: string[] }> = [
  { slug: 'super_admin', nameAr: 'مدير النظام', nameEn: 'Super Admin', perms: PERMISSIONS.map((p) => p.key) },
  {
    slug: 'store_manager',
    nameAr: 'مدير المتجر',
    nameEn: 'Store Manager',
    perms: ['products.read', 'products.write', 'categories.write', 'inventory.read', 'inventory.adjust', 'orders.read', 'orders.update', 'customers.read', 'shipping.manage', 'reports.read'],
  },
  {
    slug: 'product_manager',
    nameAr: 'مدير المنتجات',
    nameEn: 'Product Manager',
    perms: ['products.read', 'products.write', 'categories.write', 'inventory.read', 'inventory.adjust'],
  },
  {
    slug: 'order_manager',
    nameAr: 'مدير الطلبات',
    nameEn: 'Order Manager',
    perms: ['orders.read', 'orders.update', 'shipping.manage', 'customers.read'],
  },
  {
    slug: 'customer_support',
    nameAr: 'دعم العملاء',
    nameEn: 'Customer Support',
    perms: ['orders.read', 'customers.read'],
  },
  {
    slug: 'accountant',
    nameAr: 'محاسب',
    nameEn: 'Accountant',
    perms: ['orders.read', 'payments.read', 'refunds.create', 'reports.read', 'audit.read'],
  },
];

async function main(): Promise<void> {
  // 1. Default Currency (SAR)
  await prisma.currency.upsert({
    where: { code: 'SAR' },
    update: {},
    create: {
      code: 'SAR',
      nameAr: 'ريال سعودي',
      nameEn: 'Saudi Riyal',
      symbolAr: 'ر.س',
      symbolEn: 'SAR',
      minorUnitPrecision: 2,
      isActive: true,
    },
  });

  await prisma.currency.upsert({
    where: { code: 'EGP' },
    update: {},
    create: {
      code: 'EGP',
      nameAr: 'جنيه مصري',
      nameEn: 'Egyptian Pound',
      symbolAr: 'ج.م',
      symbolEn: 'EGP',
      minorUnitPrecision: 2,
      isActive: true,
    },
  });

  // 2. Default Country (Saudi Arabia - providers stay disabled until configured in Phases 4/5)
  await prisma.country.upsert({
    where: { code: 'SA' },
    update: {
      enabledPaymentProviders: [
        'moyasar',
        'tap',
        'hyperpay',
        'tabby',
        'tamara',
        'stcpay',
        'apple_pay',
        'cod',
        'bank_transfer',
      ],
    },
    create: {
      code: 'SA',
      nameAr: 'المملكة العربية السعودية',
      nameEn: 'Saudi Arabia',
      currencyCode: 'SAR',
      defaultLocale: 'ar-SA',
      supportedLocales: ['ar-SA', 'en-SA'],
      phoneCountryCode: '+966',
      timezone: 'Asia/Riyadh',
      addressSchema: {
        required: ['recipient', 'phone', 'city', 'street'],
        optional: ['region', 'district', 'postalCode', 'nationalAddressCode'],
      },
      enabledPaymentProviders: [
        'moyasar',
        'tap',
        'hyperpay',
        'tabby',
        'tamara',
        'stcpay',
        'apple_pay',
        'cod',
        'bank_transfer',
      ],
      enabledShippingProviders: ['manual', 'aramex'],
      isActive: true,
    },
  });

  await prisma.country.upsert({
    where: { code: 'EG' },
    update: {
      currencyCode: 'EGP',
      enabledPaymentProviders: ['xpay', 'cod', 'bank_transfer'],
      enabledShippingProviders: ['manual', 'aramex'],
      isActive: true,
    },
    create: {
      code: 'EG',
      nameAr: 'جمهورية مصر العربية',
      nameEn: 'Egypt',
      currencyCode: 'EGP',
      defaultLocale: 'ar-EG',
      supportedLocales: ['ar-EG', 'en-EG'],
      phoneCountryCode: '+20',
      timezone: 'Africa/Cairo',
      addressSchema: {
        required: ['recipient', 'phone', 'city', 'street'],
        optional: ['district', 'postalCode'],
      },
      enabledPaymentProviders: ['xpay', 'cod', 'bank_transfer'],
      enabledShippingProviders: ['manual', 'aramex'],
      isActive: true,
    },
  });

  // 3. Default VAT Configuration (15% inclusive, configurable in dashboard)
  const existingTax = await prisma.taxConfiguration.findFirst({
    where: { countryCode: 'SA', isDefault: true },
  });
  if (!existingTax) {
    await prisma.taxConfiguration.create({
      data: {
        countryCode: 'SA',
        nameAr: 'ضريبة القيمة المضافة',
        nameEn: 'VAT',
        taxRate: new Prisma.Decimal('0.1500'),
        isTaxInclusive: true,
        isDefault: true,
        isActive: true,
      },
    });
  }

  const existingEgyptTax = await prisma.taxConfiguration.findFirst({
    where: { countryCode: 'EG', isDefault: true },
  });
  if (!existingEgyptTax) {
    await prisma.taxConfiguration.create({
      data: {
        countryCode: 'EG',
        nameAr: 'ضريبة القيمة المضافة',
        nameEn: 'Value Added Tax',
        taxRate: new Prisma.Decimal('0.1400'),
        isTaxInclusive: true,
        isDefault: true,
        isActive: true,
      },
    });
  }

  // 4. Permissions & Roles
  const permMap = new Map<string, string>();
  for (const p of PERMISSIONS) {
    const rec = await prisma.permission.upsert({
      where: { key: p.key },
      update: { description: p.description },
      create: p,
    });
    permMap.set(p.key, rec.id);
  }

  for (const r of ROLES) {
    const role = await prisma.role.upsert({
      where: { slug: r.slug },
      update: { nameAr: r.nameAr, nameEn: r.nameEn },
      create: { slug: r.slug, nameAr: r.nameAr, nameEn: r.nameEn, isSystem: true },
    });

    for (const permKey of r.perms) {
      const permissionId = permMap.get(permKey);
      if (permissionId) {
        await prisma.rolePermission.upsert({
          where: { roleId_permissionId: { roleId: role.id, permissionId } },
          update: {},
          create: { roleId: role.id, permissionId },
        });
      }
    }
  }

  // 5. Optional Super Admin bootstrap ONLY via env vars (never hardcoded passwords!)
  const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  if (adminEmail && adminPassword && adminPassword.length >= 12) {
    const superAdminRole = await prisma.role.findUnique({ where: { slug: 'super_admin' } });
    if (superAdminRole) {
      const admin = await prisma.adminUser.upsert({
        where: { email: adminEmail.toLowerCase() },
        update: {},
        create: {
          email: adminEmail.toLowerCase(),
          fullName: 'Super Admin',
          passwordHash: await hashPassword(adminPassword),
        },
      });
      await prisma.adminRoleAssignment.upsert({
        where: { adminUserId_roleId: { adminUserId: admin.id, roleId: superAdminRole.id } },
        update: {},
        create: { adminUserId: admin.id, roleId: superAdminRole.id },
      });
    }
  }

  console.log('Seed completed for SA / SAR / ar-SA / VAT 15% / RBAC roles.');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
