export interface AuthPrincipal {
  sub: string;
  actorType: 'ADMIN' | 'CUSTOMER';
  email: string;
  roles: string[];
  permissions: string[];
}
