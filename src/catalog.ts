export interface SampleSong {
  id: string;
  title: string;
  artist: string;
  style: string;
  license: string;
  licenseUrl?: string;
  sourceUrl: string;
  aiGenerated: boolean;
  duration: number;
  original: string;
  karaoke: string;
  note?: string;
}

export interface SampleCatalog {
  version: 1;
  songs: SampleSong[];
}
