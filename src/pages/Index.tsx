import { Helmet } from 'react-helmet-async';
import { LandingPage } from '@/components/LandingPage';
import { CurrencyProvider } from '@/contexts/CurrencyContext';

const Index = () => {
  return (
    <CurrencyProvider>
      <Helmet>
        <title>Hausto - Rent an apartment in Ho Chi Minh City, viewings arranged for you</title>
        <meta name="description" content="Vibe-checked apartment rentals in Ho Chi Minh City. Hausto contacts the agents in Vietnamese, confirms each place is still available, and sends one viewing plan on WhatsApp." />
        <link rel="canonical" href="https://www.hausto.com/" />
        <meta property="og:title" content="Hausto - Rent an apartment in Ho Chi Minh City, viewings arranged for you" />
        <meta property="og:description" content="Vibe-checked apartment rentals in Ho Chi Minh City. Hausto contacts the agents in Vietnamese, confirms each place is still available, and sends one viewing plan on WhatsApp." />
        <meta property="og:url" content="https://www.hausto.com/" />
      </Helmet>
      <LandingPage />
    </CurrencyProvider>
  );
};

export default Index;
