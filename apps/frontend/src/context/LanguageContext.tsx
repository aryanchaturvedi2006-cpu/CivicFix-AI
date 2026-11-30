import { createContext, useContext, useState, ReactNode } from 'react';

type Language = 'en' | 'hi';
const dictionaries = {
  en: {
    home: 'Home', submit: 'Report Issue', myComplaints: 'My Complaints',
    map: 'Public Map', dashboard: 'Dashboard', tasks: 'Assigned Tasks',
  },
  hi: {
    home: 'मुखपृष्ठ', submit: 'शिकायत दर्ज करें', myComplaints: 'मेरी शिकायतें',
    map: 'सार्वजनिक नक्शा', dashboard: 'डैशबॉर्ड', tasks: 'सौंपे गए कार्य',
  },
};

const LanguageContext = createContext({ language: 'en' as Language, toggle: () => {}, t: dictionaries.en });

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>((localStorage.getItem('civicfix_language') as Language) || 'en');
  const toggle = () => setLanguage((current) => {
    const next = current === 'en' ? 'hi' : 'en';
    localStorage.setItem('civicfix_language', next);
    return next;
  });
  return <LanguageContext.Provider value={{ language, toggle, t: dictionaries[language] }}>{children}</LanguageContext.Provider>;
}
export const useLanguage = () => useContext(LanguageContext);
