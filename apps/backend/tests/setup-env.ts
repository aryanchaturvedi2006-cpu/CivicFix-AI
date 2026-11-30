process.env.NODE_ENV = 'test';
process.env.MONGODB_URI =
  process.env.MONGODB_URI || 'mongodb://localhost:27017/civicfix_test?replicaSet=rs0&directConnection=true';
process.env.JWT_ACCESS_SECRET =
  'civicfix_test_access_jwt_secret_at_least_32_chars';
process.env.JWT_REFRESH_SECRET =
  'civicfix_test_refresh_jwt_secret_at_least_32_chars';
