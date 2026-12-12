import logo from './logo.svg';
import './App.css';
import { Route, Routes } from 'react-router-dom';
import PreloginLandingPage from './LandingPage_PreLogin/PreloginLandingPage';
import SignupUser from './LoginAndSignup/Signup';
import LoginUser from './LoginAndSignup/LoginUser';

function App() {
  return (
    <>
      <Routes>
        <Route path="/" element={<PreloginLandingPage />} />
        <Route path="auth/signup" element={<SignupUser />} />
        <Route path="auth/login" element={<LoginUser />} />
      </Routes>
    </>
  );
}

export default App;
