export const environment = {
  production: true,
  apiUrl: 'https://scholscence-backend.onrender.com/api/v1',
  supabaseUrl: 'https://ayuwznogkbphpqukaoeo.supabase.co',
  supabaseKey: 'sb_publishable_5-moe9UnjB1y9R9AdBPVQg_SFrOU_Gs',
  geminiApiKey: '', // Optional: Can be set here or entered in Sense Assistant settings
  geminiModel: 'gemini-2.5-flash',
  redisCache: {
    enabled: false, // Set to true when Redis Gateway / Upstash is configured
    endpoint: '',   // e.g. 'https://redis-cache.schoolsense.in' or Upstash REST endpoint
    token: '',
  },
};

