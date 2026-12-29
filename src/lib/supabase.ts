import { createClient } from '@supabase/supabase-js';
import { isRecoveryReturn } from '@/lib/auth_return';
import { libraryReader, withLibraryFallback } from '@/lib/library_fallback';

const supabaseUrl = 'https://ckhtndmrcypkqrpjlzli.supabase.co';
const supabaseAnonKey = 'sb_publishable_8jeopxp1S7VUh8hj0B6syA_4rSIaJuN';

// Arrived from a "new password" e-mail link: known here, before the client
// below reads the address and clears it (its own PASSWORD_RECOVERY event may
// come before the page listens for it)
export const arrivedToResetPassword = typeof window !== 'undefined' && isRecoveryReturn(window.location.hash);

// While the database refuses, the tracks and reciters are read from the
// library's files instead (library_fallback.ts)
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: { fetch: withLibraryFallback((input, init) => fetch(input, init), libraryReader()) },
});
