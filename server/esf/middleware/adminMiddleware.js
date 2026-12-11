const { UserRepository } = require('../repositories/userRepository.js');
const users = new UserRepository();
// Use after requireAuth. The role is read from the database on every call, never from the token, so demoting an admin
// takes effect immediately.
const requireAdmin = async (req, res, next) => {
    try {
        const user = req.userId ? await users.findById(req.userId) : undefined;
        if (!user || user.role !== 'admin') {
            res.status(403).json({ error: 'Admin access required.' });
            return;
        }
        next();
    }
    catch (error) {
        next(error);
    }
};

module.exports = { requireAdmin };
