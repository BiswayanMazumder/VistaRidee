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

function App() {
  return (
    <>
      <Routes>
        <Route path="/" element={<PreloginLandingPage />} />
        <Route path="auth/signup" element={<SignupUser />} />
        <Route path="auth/login" element={<LoginUser />} />
        <Route path="go/home" element={<BookingPage />} />
        <Route path="driver/earnings" element={<EarningAndStatement />} />
        <Route path="/go/trip/live" element={<TripLivePage />} />
        <Route path="/go/trip/complete" element={<TripCompletePage />} />
      </Routes>
    </>
  );
}

export default App;
