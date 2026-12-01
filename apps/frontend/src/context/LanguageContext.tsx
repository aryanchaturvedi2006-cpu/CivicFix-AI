import { createContext, useContext, useState, ReactNode } from 'react';

export type Language = 'en' | 'hi';

export const translations = {
  en: {
    // Navigation
    home: 'Home',
    submit: 'Report Issue',
    myComplaints: 'My Complaints',
    map: 'Public Map',
    dashboard: 'Dashboard',
    tasks: 'Assigned Tasks',
    analytics: 'Analytics',
    signIn: 'Sign In',
    signOut: 'Sign Out',
    notifications: 'Notifications',
    unreadUpdates: 'unread update',
    unreadUpdatesPlural: 'unread updates',
    allCaughtUp: 'You are all caught up',
    markAllRead: 'Mark all as read',

    // Citizen Home / Dashboard
    heroTitle: 'Report local issues.',
    heroSubtitle: 'Build better cities.',
    heroDesc: 'Pin a location, add a photo, and let AI route your complaint to the right municipal team.',
    reportAnIssue: 'Report an issue',
    myReportedIssues: 'My Reported Issues',
    trackAndManage: 'Track progress and status of issues in your community',
    activeReports: 'Active Reports',
    resolvedReports: 'Resolved Reports',
    totalTracked: 'Total Tracked',
    inProgress: 'In Progress',
    resolved: 'Resolved',
    acrossAllWards: 'Under active resolution',
    myCivicActivity: 'My Civic Activity',
    recentComplaints: 'Recent Complaints',
    viewAllMyReports: 'View all my complaints',
    noReportsYet: 'No complaints submitted yet',
    noReportsYetDesc: 'Help improve Jaipur by reporting potholes, garbage, or streetlight issues in your neighborhood.',

    // Submit form
    reportTitle: 'Citizen Reporting',
    reportHeading: 'Report an issue',
    issueDetails: 'Issue Details',
    titleLabel: 'Title',
    titlePlaceholder: 'e.g. Large pothole near market',
    descLabel: 'Description',
    descPlaceholder: 'Describe the issue, nearby landmark, and urgency...',
    categoryLabel: 'Category',
    severityLabel: 'Severity',
    locationSection: 'Location',
    addressLabel: 'Address or landmark',
    addressPlaceholder: 'Area, street name, or landmark',
    useMyLocation: 'Use my location',
    gpsDetecting: 'Detecting GPS...',
    gpsSuccess: 'Location detected successfully',
    selectedCoords: 'Selected coordinates',
    mapTip: 'Tip: Click anywhere on the map or drag the pin to set the exact complaint location. Default centered on Jaipur.',
    photosSection: 'Photos',
    choosePhotos: 'Choose photos',
    photoFormats: 'JPEG, PNG or WebP · up to 3 files',
    submitComplaint: 'Submit complaint',
    submitting: 'Submitting...',
    aiSuggestion: 'AI Suggestion',
    confidence: 'confidence',

    // My complaints
    myComplaintsTitle: 'Citizen Account',
    myComplaintsHeading: 'My complaints',
    newComplaintBtn: 'New complaint',
    searchComplaints: 'Search by title or tracking number',
    tracking: 'Tracking',
    issue: 'Issue',
    category: 'Category',
    status: 'Status',
    updated: 'Updated',
    noComplaintsFound: 'No complaints found',
    noComplaintsFoundDesc: 'New reports you submit will appear here.',

    // Public map
    publicMapEyebrow: 'Community View',
    publicMapHeading: 'Nearby complaints',
    myLocationBtn: 'My location',
    jaipurCenterBtn: 'Jaipur center',

    // Complaint details
    complaintDetails: 'Complaint details',
    statusTimeline: 'Status timeline',
    beforeAndAfter: 'Before & after photos',
    before: 'Before',
    afterProof: 'After / resolution proof',
    noInitialPhotos: 'No initial photos.',
    noResolutionProof: 'No resolution proof yet.',
    upvote: 'Upvote',
    upvoted: 'Upvoted',
    authorityActions: 'Authority Actions',
    assignWorker: 'Assign worker',
    selectWorker: 'Select worker',
    changeStatus: 'Change status',
    selectStatus: 'Select status',
    internalNotes: 'Internal notes',

    // Worker
    fieldOperations: 'Field Operations',
    assignedTasks: 'Assigned tasks',
    noAssignedTasks: 'No assigned tasks',
    noAssignedTasksDesc: 'Completed assignments will be removed from this queue.',
    navigateMaps: 'Navigate',
    openTask: 'Open task',
    updateStatus: 'Update status',
    workerNotes: 'Worker notes',
    uploadProof: 'Upload after-photo proof',
    proofRequired: 'Required before a complaint can close',
    updateTaskBtn: 'Update task',

    // Auth
    createAccount: 'Create your account',
    signInTitle: 'Sign in to CivicFix',
    fullName: 'Full name',
    emailAddress: 'Email address',
    phoneNumber: 'Phone number',
    password: 'Password',
    alreadyHaveAccount: 'Already have an account? Sign in',
    newCitizen: 'New citizen? Create account',
    phoneHint: 'Indian (+91) or international format (e.g. +919876543210 or 10-digit number)',

    // Common
    loading: 'Loading...',
    allStatuses: 'All statuses',
    allCategories: 'All categories',
    priority: 'Priority',
    ward: 'Ward',
    filterBy: 'Filter by',
  },
  hi: {
    // Navigation
    home: 'मुखपृष्ठ',
    submit: 'शिकायत दर्ज करें',
    myComplaints: 'मेरी शिकायतें',
    map: 'सार्वजनिक नक्शा',
    dashboard: 'डैशबॉर्ड',
    tasks: 'सौंपे गए कार्य',
    analytics: 'एनालिटिक्स',
    signIn: 'लॉग इन करें',
    signOut: 'लॉग आउट',
    notifications: 'सूचनाएं',
    unreadUpdates: 'अपठित सूचना',
    unreadUpdatesPlural: 'अपठित सूचनाएं',
    allCaughtUp: 'आपकी सभी सूचनाएं पढ़ी जा चुकी हैं',
    markAllRead: 'सभी को पढ़ा हुआ चिह्नित करें',

    // Citizen Home / Dashboard
    heroTitle: 'स्थानीय समस्याओं की शिकायत करें।',
    heroSubtitle: 'बेहतर शहर बनाएं।',
    heroDesc: 'स्थान चुनें, फ़ोटो जोड़ें, और AI आपकी शिकायत को सही नगर निगम टीम तक पहुंचाएगा।',
    reportAnIssue: 'समस्या की शिकायत करें',
    myReportedIssues: 'मेरी दर्ज शिकायतें',
    trackAndManage: 'अपने क्षेत्र में समस्याओं की प्रगति और स्थिति को ट्रैक करें',
    activeReports: 'सक्रिय शिकायतें',
    resolvedReports: 'हल की गई शिकायतें',
    totalTracked: 'कुल ट्रैक की गई',
    inProgress: 'प्रक्रियाधीन',
    resolved: 'समाधान हुआ',
    acrossAllWards: 'सक्रिय समाधान के तहत',
    myCivicActivity: 'मेरी नागरिक गतिविधि',
    recentComplaints: 'हाल की शिकायतें',
    viewAllMyReports: 'मेरी सभी शिकायतें देखें',
    noReportsYet: 'अभी तक कोई शिकायत दर्ज नहीं की गई',
    noReportsYetDesc: 'अपने इलाके में गड्ढों, कचरे या स्ट्रीटलाइट की समस्या दर्ज कर जयपुर को बेहतर बनाएं।',

    // Submit form
    reportTitle: 'नागरिक रिपोर्टिंग',
    reportHeading: 'समस्या की रिपोर्ट करें',
    issueDetails: 'समस्या का विवरण',
    titleLabel: 'शीर्षक',
    titlePlaceholder: 'उदा. बाजार के पास बड़ा गड्ढा',
    descLabel: 'विस्तृत विवरण',
    descPlaceholder: 'समस्या, नजदीकी लैंडमार्क और तात्कालिकता का विवरण दें...',
    categoryLabel: 'श्रेणी',
    severityLabel: 'गंभीरता स्तर',
    locationSection: 'स्थान',
    addressLabel: 'पता या लैंडमार्क',
    addressPlaceholder: 'क्षेत्र, सड़क का नाम या लैंडमार्क',
    useMyLocation: 'मेरा स्थान उपयोग करें',
    gpsDetecting: 'GPS खोजा जा रहा है...',
    gpsSuccess: 'स्थान सफलतापूर्वक प्राप्त हुआ',
    selectedCoords: 'चयनित निर्देशांक',
    mapTip: 'सुझाव: सटीक स्थान चुनने के लिए मानचित्र पर कहीं भी क्लिक करें या पिन को खींचें। डिफ़ॉल्ट रूप से जयपुर केंद्रित।',
    photosSection: 'तस्वीरें',
    choosePhotos: 'तस्वीरें चुनें',
    photoFormats: 'JPEG, PNG या WebP · अधिकतम 3 फाइलें',
    submitComplaint: 'शिकायत सबमिट करें',
    submitting: 'सबमिट हो रहा है...',
    aiSuggestion: 'AI सुझाव',
    confidence: 'सटीकता',

    // My complaints
    myComplaintsTitle: 'नागरिक खाता',
    myComplaintsHeading: 'मेरी शिकायतें',
    newComplaintBtn: 'नई शिकायत',
    searchComplaints: 'शीर्षक या ट्रैकिंग नंबर से खोजें',
    tracking: 'ट्रैकिंग',
    issue: 'मुद्दा',
    category: 'श्रेणी',
    status: 'स्थिति',
    updated: 'अद्यतित',
    noComplaintsFound: 'कोई शिकायत नहीं मिली',
    noComplaintsFoundDesc: 'आपके द्वारा सबमिट की गई नई रिपोर्ट यहां दिखाई देंगी।',

    // Public map
    publicMapEyebrow: 'सामुदायिक दृश्य',
    publicMapHeading: 'आस-पास की शिकायतें',
    myLocationBtn: 'मेरा स्थान',
    jaipurCenterBtn: 'जयपुर केंद्र',

    // Complaint details
    complaintDetails: 'शिकायत का विवरण',
    statusTimeline: 'स्थिति समयरेखा',
    beforeAndAfter: 'पहले और बाद की तस्वीरें',
    before: 'पहले',
    afterProof: 'समाधान प्रमाण',
    noInitialPhotos: 'कोई प्रारंभिक तस्वीर नहीं।',
    noResolutionProof: 'अभी तक कोई समाधान प्रमाण नहीं।',
    upvote: 'समर्थन करें',
    upvoted: 'समर्थन दिया',
    authorityActions: 'अधिकारी कार्रवाई',
    assignWorker: 'कर्मचारी नियुक्त करें',
    selectWorker: 'कर्मचारी चुनें',
    changeStatus: 'स्थिति बदलें',
    selectStatus: 'स्थिति चुनें',
    internalNotes: 'आंतरिक नोट्स',

    // Worker
    fieldOperations: 'क्षेत्रीय कार्य',
    assignedTasks: 'सौंपे गए कार्य',
    noAssignedTasks: 'कोई सौंपा गया कार्य नहीं',
    noAssignedTasksDesc: 'पूरे किए गए कार्य इस कतार से हटा दिए जाएंगे।',
    navigateMaps: 'दिशा-निर्देश',
    openTask: 'कार्य खोलें',
    updateStatus: 'स्थिति अपडेट करें',
    workerNotes: 'कार्यकर्ता की टिप्पणी',
    uploadProof: 'समाधान प्रमाण अपलोड करें',
    proofRequired: 'शिकायत बंद होने से पहले आवश्यक है',
    updateTaskBtn: 'कार्य अद्यतन करें',

    // Auth
    createAccount: 'अपना खाता बनाएं',
    signInTitle: 'CivicFix में साइन इन करें',
    fullName: 'पूरा नाम',
    emailAddress: 'ईमेल पता',
    phoneNumber: 'फ़ोन नंबर',
    password: 'पासवर्ड',
    alreadyHaveAccount: 'क्या पहले से खाता है? साइन इन करें',
    newCitizen: 'नए नागरिक? खाता बनाएं',
    phoneHint: 'भारतीय (+91) या अंतर्राष्ट्रीय प्रारूप (उदा. +919876543210 या 10 अंकों का नंबर)',

    // Common
    loading: 'लोड हो रहा है...',
    allStatuses: 'सभी स्थितियां',
    allCategories: 'सभी श्रेणियां',
    priority: 'प्राथमिकता',
    ward: 'वार्ड',
    filterBy: 'फ़िल्टर करें',
  },
};

const LanguageContext = createContext({
  language: 'en' as Language,
  toggle: () => {},
  t: translations.en,
});

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>(
    () => ((localStorage.getItem('civicfix_language') as Language) || 'en')
  );

  const toggle = () =>
    setLanguage((current) => {
      const next = current === 'en' ? 'hi' : 'en';
      localStorage.setItem('civicfix_language', next);
      return next;
    });

  return (
    <LanguageContext.Provider value={{ language, toggle, t: translations[language] }}>
      {children}
    </LanguageContext.Provider>
  );
}

export const useLanguage = () => useContext(LanguageContext);
