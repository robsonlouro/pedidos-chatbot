import 'dotenv/config';

const required = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Variável obrigatória ausente: ${name}`);
  return value;
};
const idList = (value) => String(value || '').split(',').map((id) => id.trim()).filter(Boolean);

export const config = {
  telegramToken: required('TELEGRAM_BOT_TOKEN'),
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  // Recebem os pedidos novos, mudam o status e atendem o /humano.
  staffIds: idList(process.env.TELEGRAM_STAFF_IDS),
};
