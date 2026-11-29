import { createClient } from '@supabase/supabase-js';
import { isRecoveryReturn } from '@/lib/auth_return';

const supabaseUrl = 'https://ckhtndmrcypkqrpjlzli.supabase.co';
const supabaseAnonKey = 'sb_publishable_8jeopxp1S7VUh8hj0B6syA_4rSIaJuN';

// Arrived from a "new password" e-mail link: known here, before the client
// below reads the address and clears it (its own PASSWORD_RECOVERY event may
// come before the page listens for it)
export const arrivedToResetPassword = typeof window !== 'undefined' && isRecoveryReturn(window.location.hash);

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
