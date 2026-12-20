"""Create a project-local candidate signing identity without printing credentials."""
from pathlib import Path
import os
import secrets
import subprocess

root = Path(__file__).resolve().parents[1]
properties = root / 'signing.local.properties'
key = root / '.signing/lucky-android.jks'
if properties.exists() or key.exists():
    if not (properties.is_file() and key.is_file()):
        raise SystemExit('Incomplete signing identity exists, preserve it and resolve before proceeding')
    print('Existing local candidate signing identity retained')
else:
    key.parent.mkdir(exist_ok=True)
    password = secrets.token_urlsafe(36)
    environment = os.environ.copy()
    environment['LUCKY_KEYSTORE_PASSWORD'] = password
    java_home = Path(os.environ.get('JAVA_HOME', r'C:\Java\jdk-17'))
    subprocess.run([str(java_home / 'bin/keytool.exe'), '-genkeypair', '-keystore', str(key),
                    '-storetype', 'PKCS12', '-alias', 'lucky-android', '-keyalg', 'RSA', '-keysize', '3072',
                    '-validity', '10000', '-dname', 'CN=Lucky Android Local Candidate',
                    '-storepass:env', 'LUCKY_KEYSTORE_PASSWORD', '-keypass:env', 'LUCKY_KEYSTORE_PASSWORD'],
                   env=environment, check=True, capture_output=True)
    with properties.open('x', encoding='utf-8', newline='\n') as output:
        output.write(f'storeFile=.signing/lucky-android.jks\nstorePassword={password}\n'
                     f'keyAlias=lucky-android\nkeyPassword={password}\n')
    print('Created local candidate key and ignored signing properties, credentials omitted')
