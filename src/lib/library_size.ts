// The library's size as «من نحن» says it: its tracks, its reciters, and its
// sections that have tracks (an empty one is not offered for browsing either;
// one that can't be asked counts, as the browsing does). Counted when the site
// is built, and again in the visitor's browser (components/info/AboutStats.tsx),
// so the page says what the library has today, as the category pages do (W5).
import { supabase } from '@/lib/supabase';
import { CATEGORY_LIST, CATEGORY_VALUES } from '@/utils/categories';

export type LibrarySize = { tracks: number; reciters: number; sections: number };

export const NO_SIZE: LibrarySize = { tracks: 0, reciters: 0, sections: 0 };

export async function librarySize(): Promise<LibrarySize> {
  try {
    const [tracks, reciters, ...sections] = await Promise.all([
      supabase.from('audio_library').select('id', { count: 'exact', head: true }),
      supabase.from('reciters').select('id', { count: 'exact', head: true }).neq('name', 'مجهول'),
      ...CATEGORY_LIST.map(c => supabase.from('audio_library').select('id').in('category', CATEGORY_VALUES[c.id] ?? [c.id]).limit(1)),
    ]);
    if (tracks.error || reciters.error) return NO_SIZE;
    const withTracks = sections.filter(s => s.error || (s.data?.length ?? 0) > 0).length;
    return { tracks: tracks.count ?? 0, reciters: reciters.count ?? 0, sections: withTracks };
  } catch {
    return NO_SIZE;
  }
}
