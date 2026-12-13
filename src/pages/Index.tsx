import { Helmet } from 'react-helmet-async';
import { LandingPage } from '@/components/LandingPage';
import { CurrencyProvider } from '@/contexts/CurrencyContext';

const Index = () => {
  return (
    <CurrencyProvider>
      <Helmet>
        <title>Hausto - Saigon rental vibe check</title>
        <meta name="description" content="Vibe check apartments for rent in Saigon, Ho Chi Minh City. Hausto confirms each place is still available and sends your viewing plan on WhatsApp." />
        <link rel="canonical" href="https://www.hausto.com/" />
        <meta property="og:title" content="Hausto - Saigon rental vibe check" />
        <meta property="og:description" content="Vibe check apartments for rent in Saigon, Ho Chi Minh City. Hausto confirms each place is still available and sends your viewing plan on WhatsApp." />
        <meta name="twitter:title" content="Hausto - Saigon rental vibe check" />
        <meta name="twitter:description" content="Vibe check apartments for rent in Saigon, Ho Chi Minh City. Hausto confirms each place is still available and sends your viewing plan on WhatsApp." />
        <meta property="og:url" content="https://www.hausto.com/" />
      </Helmet>
      <LandingPage />
    </CurrencyProvider>
  );
};

export default Index;
