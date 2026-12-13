import React, { useEffect, useState } from 'react'
import Driver_OBD_Header from './Driver_OBD_Header'
import { apiRequest, getSession } from '../Components/StateTransfer';

const Driver_OBD_Page = () => {
  const [profile, setProfile] = useState('');
    useEffect(() => {
      if (!getSession()) return undefined
      const controller = new AbortController()
      apiRequest('/api/auth/profile', { signal: controller.signal })
        .then((data) => {
          console.log('profile response:', data.user_type)
          setProfile(data.user_type);
        })
        .catch(() => { })
      return () => controller.abort()
    }, [])
  return (
    <div>
    <Driver_OBD_Header/>
    </div>
  )
}

export default Driver_OBD_Page
