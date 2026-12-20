package com.lucky.accelerator

import android.app.Application
import com.lucky.accelerator.data.AppRepository

class LuckyApp : Application() {
    lateinit var repository: AppRepository
        private set
    override fun onCreate() {
        super.onCreate()
        repository = AppRepository(this)
    }
}
