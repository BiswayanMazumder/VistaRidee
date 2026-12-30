import logo from './logo.svg';
import './App.css';
import { Route, Routes } from 'react-router-dom';
import PreloginLandingPage from './LandingPage_PreLogin/PreloginLandingPage';
import SignupUser from './LoginAndSignup/Signup';
import LoginUser from './LoginAndSignup/LoginUser';
import BookingPage from './BookingPage/BookingPage';
import TripLivePage from './BookingPage/TripLivePage';
import TripCompletePage from './BookingPage/TripCompletePage';
import EarningAndStatement from './Driver_Page/ApprovedDriverPage/EarningAndStatement';
import TripsandActivity from './Driver_Page/ApprovedDriverPage/TripsandActivity';
import TripRecorder from './reusable_Components/TripRecorder';
import PreLoginLandingPage_Festive from './LandingPage_PreLogin/PreLoginLandingPage_Festive';
import UserActivity from './BookingPage/UserActivity';

function App() {
  return (
    <TripRecorder>
      <Routes>
        <Route path="/" element={<PreLoginLandingPage_Festive />} />
        <Route path="auth/signup" element={<SignupUser />} />
        <Route path="auth/login" element={<LoginUser />} />
        <Route path="go/home" element={<BookingPage />} />
        <Route path="driver/earnings" element={<EarningAndStatement />} />
        <Route path="/go/trip/live" element={<TripLivePage />} />
        <Route path="/driver/trips" element={<TripsandActivity />} />
        <Route path="/go/trip/complete" element={<TripCompletePage />} />
        <Route path="/go/activity" element={<UserActivity />} />
      </Routes>
    </TripRecorder>
  );
}

export default App;
